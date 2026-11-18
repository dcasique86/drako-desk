use std::collections::HashSet;
use std::path::{Path, PathBuf};

use chrono::{DateTime, Local};
use tauri::{AppHandle, State};
use tauri_plugin_opener::OpenerExt;

use crate::commands::audit;
use crate::db;
use crate::error::AppError;
use crate::models::{DirEntry, DirListing, DirectoryRoot, LaunchApp, SystemInfo};
use crate::state::AppState;

const MAX_ENTRIES: usize = 400;
const MAX_APPS: usize = 240;
const MAX_SHORTCUT_DEPTH: usize = 4;

fn allowed_roots() -> Vec<DirectoryRoot> {
    let candidates: [(&str, Option<PathBuf>); 6] = [
        ("Escritorio", dirs::desktop_dir()),
        ("Documentos", dirs::document_dir()),
        ("Descargas", dirs::download_dir()),
        ("Imágenes", dirs::picture_dir()),
        ("Música", dirs::audio_dir()),
        ("Vídeos", dirs::video_dir()),
    ];

    candidates
        .into_iter()
        .filter_map(|(label, path)| {
            let path = path?;
            if path.exists() {
                Some(DirectoryRoot {
                    label: label.to_string(),
                    path: path.to_string_lossy().to_string(),
                })
            } else {
                None
            }
        })
        .collect()
}

/// Devuelve la ruta tal como debe mostrarse al usuario, sin el prefijo
/// "verbatim" que añade `canonicalize` en Windows (`\\?\` o `\\?\UNC\`).
fn display_path(path: &Path) -> String {
    let raw = path.to_string_lossy().replace('/', "\\");
    match raw.strip_prefix(r"\\?\UNC\") {
        Some(rest) => format!(r"\\{rest}"),
        None => raw.strip_prefix(r"\\?\").unwrap_or(&raw).to_string(),
    }
}

/// Normaliza una ruta para poder compararla con otra.
///
/// `std::fs::canonicalize` en Windows devuelve rutas "verbatim" con el prefijo
/// `\\?\`. Sin quitarlo, comparar la ruta canonicalizada con las carpetas
/// permitidas falla siempre y el explorador niega cualquier acceso.
fn normalize(path: &Path) -> String {
    display_path(path).trim_end_matches('\\').to_lowercase()
}

fn is_within(path: &Path, root: &Path) -> bool {
    let path = normalize(path);
    let root = normalize(root);
    path == root || path.starts_with(&format!("{root}\\"))
}

/// Comprueba que la ruta esté dentro de las carpetas personales permitidas
/// o del directorio de datos de la propia aplicación.
fn ensure_allowed(path: &Path, data_dir: &str) -> Result<PathBuf, AppError> {
    let canonical = path
        .canonicalize()
        .map_err(|_| AppError::invalid("La ruta no existe o no es accesible."))?;

    let inside_roots = allowed_roots()
        .iter()
        .any(|root| is_within(&canonical, Path::new(&root.path)));

    if inside_roots || is_within(&canonical, Path::new(data_dir)) {
        Ok(canonical)
    } else {
        Err(AppError::permission_denied(
            "Esa ruta está fuera de las carpetas permitidas por Drako.",
        ))
    }
}

/// Raíces del menú Inicio: la del usuario y la del equipo. Solo se aceptan
/// accesos directos de estas carpetas: nunca rutas arbitrarias de .exe.
fn start_menu_roots() -> Vec<(&'static str, PathBuf)> {
    let user = dirs::data_dir().map(|path| {
        path.join("Microsoft")
            .join("Windows")
            .join("Start Menu")
            .join("Programs")
    });
    let system = std::env::var_os("ProgramData").map(|path| {
        PathBuf::from(path)
            .join("Microsoft")
            .join("Windows")
            .join("Start Menu")
            .join("Programs")
    });

    [("user", user), ("system", system)]
        .into_iter()
        .filter_map(|(source, path)| {
            let path = path?;
            path.exists().then_some((source, path))
        })
        .collect()
}

/// Devuelve el nombre visible de un acceso directo, o `None` si no es un
/// `.lnk` o si es un desinstalador (no queremos ofrecer eso como «abrir app»).
fn shortcut_name(path: &Path) -> Option<String> {
    let extension = path.extension().and_then(|value| value.to_str())?;
    if !extension.eq_ignore_ascii_case("lnk") {
        return None;
    }

    let name = path.file_stem()?.to_string_lossy().trim().to_string();
    if name.is_empty() {
        return None;
    }

    let lower = name.to_lowercase();
    if lower.contains("uninstall") || lower.contains("desinstalar") {
        return None;
    }

    Some(name)
}

fn collect_shortcuts(
    dir: &Path,
    source: &str,
    depth: usize,
    seen: &mut HashSet<String>,
    apps: &mut Vec<LaunchApp>,
) {
    if depth > MAX_SHORTCUT_DEPTH || apps.len() >= MAX_APPS {
        return;
    }

    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };

    for entry in entries.flatten() {
        if apps.len() >= MAX_APPS {
            return;
        }

        let path = entry.path();
        let Ok(metadata) = entry.metadata() else {
            continue;
        };

        if metadata.is_dir() {
            collect_shortcuts(&path, source, depth + 1, seen, apps);
            continue;
        }

        let Some(name) = shortcut_name(&path) else {
            continue;
        };

        // Dos menús (usuario y equipo) repiten muchas entradas: se queda la
        // primera, que es la del usuario.
        if !seen.insert(name.to_lowercase()) {
            continue;
        }

        apps.push(LaunchApp {
            name,
            path: display_path(&path),
            source: source.to_string(),
        });
    }
}

/// Valida que la ruta sea un `.lnk` real dentro del menú Inicio. La
/// comprobación se hace en Rust: la UI no puede saltársela.
fn ensure_start_menu_shortcut(path: &Path) -> Result<PathBuf, AppError> {
    if shortcut_name(path).is_none() {
        return Err(AppError::permission_denied(
            "Solo se pueden iniciar accesos directos del menú Inicio.",
        ));
    }

    let canonical = path
        .canonicalize()
        .map_err(|_| AppError::invalid("El acceso directo ya no existe."))?;

    if !canonical.is_file() {
        return Err(AppError::invalid("El acceso directo ya no existe."));
    }

    let inside = start_menu_roots().iter().any(|(_, root)| {
        root.canonicalize()
            .map(|root| is_within(&canonical, &root))
            .unwrap_or(false)
    });

    if inside {
        Ok(canonical)
    } else {
        Err(AppError::permission_denied(
            "Ese acceso directo no está en el menú Inicio.",
        ))
    }
}

#[tauri::command]
pub fn pc_system_info(state: State<'_, AppState>) -> Result<SystemInfo, AppError> {
    {
        let conn = state.conn()?;
        db::require_permission(&conn, "pc.system_info")?;
    }

    let mut system = sysinfo::System::new_all();
    system.refresh_all();

    let total = system.total_memory() as f64 / 1024.0 / 1024.0 / 1024.0;
    let free = system.available_memory() as f64 / 1024.0 / 1024.0 / 1024.0;

    Ok(SystemInfo {
        os: sysinfo::System::long_os_version()
            .or_else(sysinfo::System::name)
            .unwrap_or_else(|| "Windows".to_string()),
        os_version: sysinfo::System::os_version().unwrap_or_else(|| "—".to_string()),
        hostname: sysinfo::System::host_name().unwrap_or_else(|| "Equipo local".to_string()),
        cpu_count: system.cpus().len(),
        total_memory_gb: (total * 10.0).round() / 10.0,
        free_memory_gb: (free * 10.0).round() / 10.0,
        app_version: env!("CARGO_PKG_VERSION").to_string(),
        db_path: state.db_path.clone(),
        data_dir: state.data_dir.clone(),
        uptime_seconds: sysinfo::System::uptime(),
    })
}

#[tauri::command]
pub fn pc_roots() -> Result<Vec<DirectoryRoot>, AppError> {
    Ok(allowed_roots())
}

/// Deja constancia de una carpeta explorada. Igual que el resto del registro,
/// nunca bloquea la acción principal: si SQLite falla, se ignora.
fn log_list(state: &State<'_, AppState>, path: &Path, detail: Option<&str>, result: &str) {
    if let Ok(conn) = state.conn() {
        let _ = audit::record(&conn, "list_dir", &display_path(path), detail, result);
    }
}

#[tauri::command]
pub fn pc_list_dir(
    state: State<'_, AppState>,
    path: Option<String>,
) -> Result<DirListing, AppError> {
    // La vista inicial (sin ruta) no se registra: es una carga automática.
    // Solo las carpetas que el usuario abre explícitamente dejan rastro.
    let explicit = path
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string);

    if let Err(err) = {
        let conn = state.conn()?;
        db::require_permission(&conn, "pc.read_files")
    } {
        if let Some(value) = explicit.as_deref() {
            log_list(&state, Path::new(value), Some(&err.message), "denied");
        }
        return Err(err);
    }

    let roots = allowed_roots();
    let requested = match explicit.as_deref() {
        Some(value) => PathBuf::from(value),
        None => roots
            .first()
            .map(|root| PathBuf::from(&root.path))
            .ok_or_else(|| AppError::new("NO_ROOTS", "No se encontraron carpetas personales."))?,
    };

    let target = match ensure_allowed(&requested, &state.data_dir) {
        Ok(target) => target,
        Err(err) => {
            if let Some(value) = explicit.as_deref() {
                log_list(&state, Path::new(value), Some(&err.message), "error");
            }
            return Err(err);
        }
    };

    let read_dir = match std::fs::read_dir(&target) {
        Ok(read_dir) => read_dir,
        Err(err) => {
            let message = format!("No se pudo leer la carpeta: {err}");
            if explicit.is_some() {
                log_list(&state, &target, Some(&message), "error");
            }
            return Err(AppError::new("READ_DIR", message));
        }
    };

    let mut entries: Vec<DirEntry> = Vec::new();

    for item in read_dir.flatten().take(MAX_ENTRIES) {
        let entry_path = item.path();
        let metadata = match item.metadata() {
            Ok(metadata) => metadata,
            Err(_) => continue,
        };

        let name = item.file_name().to_string_lossy().to_string();
        if name.starts_with("$") {
            continue;
        }

        let modified = metadata
            .modified()
            .ok()
            .map(|value| DateTime::<Local>::from(value).to_rfc3339());

        entries.push(DirEntry {
            name,
            path: display_path(&entry_path),
            is_directory: metadata.is_dir(),
            size: if metadata.is_file() {
                metadata.len()
            } else {
                0
            },
            modified,
        });
    }

    entries.sort_by(|a, b| {
        b.is_directory
            .cmp(&a.is_directory)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });

    let parent = target.parent().and_then(|candidate| {
        let inside = roots
            .iter()
            .any(|root| is_within(candidate, Path::new(&root.path)));
        if inside {
            Some(display_path(candidate))
        } else {
            None
        }
    });

    if explicit.is_some() {
        log_list(&state, &target, None, "ok");
    }

    Ok(DirListing {
        path: display_path(&target),
        parent,
        entries,
    })
}

#[tauri::command]
pub fn pc_open_path(
    app: AppHandle,
    state: State<'_, AppState>,
    path: String,
) -> Result<(), AppError> {
    if let Err(err) = {
        let conn = state.conn()?;
        db::require_permission(&conn, "pc.open_paths")
    } {
        let shown = display_path(Path::new(&path));
        let conn = state.conn()?;
        let _ = audit::record(&conn, "open_path", &shown, Some(&err.message), "denied");
        return Err(err);
    }

    let target = match ensure_allowed(Path::new(&path), &state.data_dir) {
        Ok(target) => target,
        Err(err) => {
            let shown = display_path(Path::new(&path));
            let conn = state.conn()?;
            let _ = audit::record(&conn, "open_path", &shown, Some(&err.message), "error");
            return Err(err);
        }
    };

    let shown = display_path(&target);
    match app.opener().open_path(shown.clone(), None::<&str>) {
        Ok(()) => {
            let conn = state.conn()?;
            let _ = audit::record(&conn, "open_path", &shown, None, "ok");
            Ok(())
        }
        Err(err) => {
            let message = format!("No se pudo abrir la ruta: {err}");
            let conn = state.conn()?;
            let _ = audit::record(&conn, "open_path", &shown, Some(&message), "error");
            Err(AppError::new("OPEN_PATH", message))
        }
    }
}

#[tauri::command]
pub fn pc_apps_list(state: State<'_, AppState>) -> Result<Vec<LaunchApp>, AppError> {
    {
        let conn = state.conn()?;
        db::require_permission(&conn, "pc.launch_apps")?;
    }

    let mut apps = Vec::new();
    let mut seen = HashSet::new();
    for (source, root) in start_menu_roots() {
        collect_shortcuts(&root, source, 0, &mut seen, &mut apps);
    }

    apps.sort_by_key(|a| a.name.to_lowercase());
    Ok(apps)
}

#[tauri::command]
pub fn pc_launch_app(
    app: AppHandle,
    state: State<'_, AppState>,
    path: String,
) -> Result<(), AppError> {
    if let Err(err) = {
        let conn = state.conn()?;
        db::require_permission(&conn, "pc.launch_apps")
    } {
        let shown = display_path(Path::new(&path));
        let conn = state.conn()?;
        let _ = audit::record(&conn, "launch_app", &shown, Some(&err.message), "denied");
        return Err(err);
    }

    let target = match ensure_start_menu_shortcut(Path::new(&path)) {
        Ok(target) => target,
        Err(err) => {
            let shown = display_path(Path::new(&path));
            let conn = state.conn()?;
            let _ = audit::record(&conn, "launch_app", &shown, Some(&err.message), "error");
            return Err(err);
        }
    };

    // Abrir el `.lnk` con el manejador del sistema es lo mismo que hacer
    // doble clic: Windows resuelve el destino. Nunca se ejecuta una ruta
    // arbitraria ni se pasa por una shell.
    let shown = display_path(&target);
    match app.opener().open_path(shown.clone(), None::<&str>) {
        Ok(()) => {
            let conn = state.conn()?;
            let _ = audit::record(&conn, "launch_app", &shown, None, "ok");
            Ok(())
        }
        Err(err) => {
            let message = format!("No se pudo iniciar la aplicación: {err}");
            let conn = state.conn()?;
            let _ = audit::record(&conn, "launch_app", &shown, Some(&message), "error");
            Err(AppError::new("LAUNCH_APP", message))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normaliza_rutas_verbatim_de_windows() {
        let verbatim = Path::new(r"\\?\C:\Users\Ana\Documents");
        let plain = Path::new(r"C:\Users\Ana\Documents");
        assert_eq!(normalize(verbatim), normalize(plain));
    }

    #[test]
    fn normaliza_rutas_unc_verbatim() {
        let verbatim = Path::new(r"\\?\UNC\servidor\equipo\carpeta");
        let plain = Path::new(r"\\servidor\equipo\carpeta");
        assert_eq!(normalize(verbatim), normalize(plain));
    }

    #[test]
    fn muestra_rutas_sin_prefijo_verbatim() {
        assert_eq!(
            display_path(Path::new(r"\\?\C:\Users\Ana\Documents")),
            r"C:\Users\Ana\Documents"
        );
        assert_eq!(
            display_path(Path::new(r"\\?\UNC\servidor\equipo")),
            r"\\servidor\equipo"
        );
        assert_eq!(display_path(Path::new(r"C:\Users\Ana")), r"C:\Users\Ana");
    }

    #[test]
    fn acepta_la_carpeta_y_sus_hijos() {
        let root = Path::new(r"\\?\C:\Users\Ana\Documents");
        assert!(is_within(root, Path::new(r"C:\Users\Ana\Documents")));
        assert!(is_within(
            Path::new(r"\\?\C:\Users\Ana\Documents\Proyectos"),
            Path::new(r"C:\Users\Ana\Documents")
        ));
    }

    #[test]
    fn rechaza_rutas_fuera_de_la_carpeta() {
        let root = Path::new(r"C:\Users\Ana\Documents");
        assert!(!is_within(
            Path::new(r"C:\Users\Ana\DocumentsSecretos"),
            root
        ));
        assert!(!is_within(Path::new(r"C:\Windows\System32"), root));
        assert!(!is_within(Path::new(r"C:\Users\Ana"), root));
    }

    #[test]
    fn solo_acepta_accesos_directos_lnk() {
        assert_eq!(
            shortcut_name(Path::new(r"C:\Inicio\Google Chrome.lnk")),
            Some("Google Chrome".to_string())
        );
        assert_eq!(shortcut_name(Path::new(r"C:\Inicio\notas.txt")), None);
        assert_eq!(shortcut_name(Path::new(r"C:\Inicio\sin_extension")), None);
    }

    #[test]
    fn no_ofrece_desinstaladores_como_aplicaciones() {
        assert_eq!(
            shortcut_name(Path::new(r"C:\Inicio\Uninstall Steam.lnk")),
            None
        );
        assert_eq!(
            shortcut_name(Path::new(r"C:\Inicio\Desinstalar juego.lnk")),
            None
        );
    }
}
