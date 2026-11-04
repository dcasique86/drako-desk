use std::path::{Path, PathBuf};

use chrono::{DateTime, Local};
use tauri::{AppHandle, State};
use tauri_plugin_opener::OpenerExt;

use crate::db;
use crate::error::AppError;
use crate::models::{DirEntry, DirListing, DirectoryRoot, SystemInfo};
use crate::state::AppState;

const MAX_ENTRIES: usize = 400;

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

#[tauri::command]
pub fn pc_list_dir(
    state: State<'_, AppState>,
    path: Option<String>,
) -> Result<DirListing, AppError> {
    {
        let conn = state.conn()?;
        db::require_permission(&conn, "pc.read_files")?;
    }

    let roots = allowed_roots();
    let requested = match path {
        Some(value) if !value.trim().is_empty() => PathBuf::from(value),
        _ => roots
            .first()
            .map(|root| PathBuf::from(&root.path))
            .ok_or_else(|| AppError::new("NO_ROOTS", "No se encontraron carpetas personales."))?,
    };

    let target = ensure_allowed(&requested, &state.data_dir)?;

    let read_dir = std::fs::read_dir(&target)
        .map_err(|err| AppError::new("READ_DIR", format!("No se pudo leer la carpeta: {err}")))?;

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
    {
        let conn = state.conn()?;
        db::require_permission(&conn, "pc.open_paths")?;
    }

    let target = ensure_allowed(Path::new(&path), &state.data_dir)?;

    app.opener()
        .open_path(target.to_string_lossy().to_string(), None::<&str>)
        .map_err(|err| AppError::new("OPEN_PATH", format!("No se pudo abrir la ruta: {err}")))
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
}
