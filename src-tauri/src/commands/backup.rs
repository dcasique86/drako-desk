use std::fs;
use std::path::{Path, PathBuf};

use chrono::{DateTime, Local, NaiveDateTime, SecondsFormat, TimeZone, Utc};
use rusqlite::Connection;
use serde::Serialize;
use tauri::{AppHandle, State};
use tauri_plugin_opener::OpenerExt;

use crate::error::AppError;
use crate::state::AppState;

/// Copias locales acotadas: las diez más recientes bastan para volver atrás
/// sin convertir la carpeta de datos en un archivo histórico sin límite.
pub const MAX_BACKUPS: usize = 10;
const PREFIX: &str = "drako-";
const SUFFIX: &str = ".db";

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupEntry {
    pub file_name: String,
    pub path: String,
    pub size_bytes: u64,
    pub created_at: String,
}

/// Resultado de una restauración: la copia que quedó activa y la copia de
/// seguridad que se hizo del estado anterior justo antes de sustituirlo.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupRestoreResult {
    pub restored: BackupEntry,
    pub safety: BackupEntry,
}

fn backups_dir(data_dir: &str) -> PathBuf {
    Path::new(data_dir).join("backups")
}

fn ensure_dir(dir: &Path) -> Result<(), AppError> {
    fs::create_dir_all(dir).map_err(|err| {
        AppError::new(
            "BACKUP_DIR",
            format!("No se pudo preparar la carpeta de copias: {err}"),
        )
    })
}

fn is_backup_name(name: &str) -> bool {
    name.starts_with(PREFIX) && name.ends_with(SUFFIX) && name.len() > PREFIX.len() + SUFFIX.len()
}

/// La fecha sale del nombre (`drako-AAAAMMDD-HHMMSS.db`), que es estable
/// aunque el archivo se copie o se mueva. Si el nombre no se puede leer, se
/// usa la fecha de modificación.
fn created_at_for(path: &Path, name: &str) -> String {
    let stamp = name
        .strip_prefix(PREFIX)
        .and_then(|rest| rest.strip_suffix(SUFFIX))
        .and_then(|rest| rest.get(..15))
        .and_then(|head| NaiveDateTime::parse_from_str(head, "%Y%m%d-%H%M%S").ok())
        .and_then(|naive| Local.from_local_datetime(&naive).single())
        .map(|local| local.with_timezone(&Utc));

    let stamp = stamp.or_else(|| {
        fs::metadata(path)
            .and_then(|meta| meta.modified())
            .ok()
            .map(|modified| DateTime::<Local>::from(modified).with_timezone(&Utc))
    });

    stamp
        .map(|value| value.to_rfc3339_opts(SecondsFormat::Millis, true))
        .unwrap_or_else(crate::db::now_iso)
}

fn entry_for(path: &Path) -> Result<BackupEntry, AppError> {
    let name = path
        .file_name()
        .and_then(|value| value.to_str())
        .unwrap_or_default()
        .to_string();
    let size_bytes = fs::metadata(path).map(|meta| meta.len()).unwrap_or(0);

    Ok(BackupEntry {
        created_at: created_at_for(path, &name),
        file_name: name,
        path: path.to_string_lossy().to_string(),
        size_bytes,
    })
}

/// Lista las copias existentes, de la más reciente a la más antigua. El
/// nombre incluye la fecha con ancho fijo, así que el orden alfabético es
/// también el orden cronológico.
fn list_in(dir: &Path) -> Result<Vec<BackupEntry>, AppError> {
    let read_dir = match fs::read_dir(dir) {
        Ok(read_dir) => read_dir,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(err) => {
            return Err(AppError::new(
                "BACKUP_LIST",
                format!("No se pudo leer la carpeta de copias: {err}"),
            ))
        }
    };

    let mut entries: Vec<BackupEntry> = Vec::new();
    for item in read_dir.flatten() {
        let path = item.path();
        let name = item.file_name().to_string_lossy().to_string();
        if !is_backup_name(&name) || !path.is_file() {
            continue;
        }
        entries.push(entry_for(&path)?);
    }

    entries.sort_by(|a, b| b.file_name.cmp(&a.file_name));
    Ok(entries)
}

/// Conserva solo las `MAX_BACKUPS` más recientes. Devuelve cuántas borró.
fn prune(dir: &Path) -> Result<usize, AppError> {
    let mut names: Vec<String> = fs::read_dir(dir)
        .map_err(|err| {
            AppError::new(
                "BACKUP_PRUNE",
                format!("No se pudo revisar la carpeta de copias: {err}"),
            )
        })?
        .flatten()
        .map(|item| item.file_name().to_string_lossy().to_string())
        .filter(|name| is_backup_name(name))
        .collect();

    names.sort();
    if names.len() <= MAX_BACKUPS {
        return Ok(0);
    }

    let excess = names.len() - MAX_BACKUPS;
    let mut removed = 0;
    for name in names.into_iter().take(excess) {
        if fs::remove_file(dir.join(&name)).is_ok() {
            removed += 1;
        }
    }
    Ok(removed)
}

/// Comprueba que la copia se puede abrir, que no está corrupta y que
/// conserva el esquema esperado. Devuelve la versión de esquema encontrada.
fn inspect(conn: &Connection) -> Result<i64, AppError> {
    let integrity: String = conn
        .query_row("PRAGMA integrity_check", [], |row| row.get(0))
        .map_err(|err| {
            AppError::new(
                "BACKUP_INVALID",
                format!("La copia no se pudo verificar: {err}"),
            )
        })?;
    if integrity != "ok" {
        return Err(AppError::new(
            "BACKUP_INVALID",
            "La copia está dañada y no se puede usar.",
        ));
    }

    let version: i64 = conn
        .query_row("PRAGMA user_version", [], |row| row.get(0))
        .map_err(|err| {
            AppError::new(
                "BACKUP_INVALID",
                format!("La copia no tiene versión legible: {err}"),
            )
        })?;

    let has_settings: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'settings'",
            [],
            |row| row.get(0),
        )
        .map_err(|err| {
            AppError::new(
                "BACKUP_INVALID",
                format!("La copia no tiene el esquema esperado: {err}"),
            )
        })?;
    if has_settings != 1 {
        return Err(AppError::new(
            "BACKUP_INVALID",
            "La copia no parece una base de datos de Drako Desk.",
        ));
    }

    Ok(version)
}

/// Una copia recién creada debe estar exactamente en la versión de esta app:
/// si no, se borra para no dejar una falsa sensación de seguridad.
fn validate(path: &Path, expected_version: i64) -> Result<(), AppError> {
    let conn = Connection::open(path).map_err(|err| {
        AppError::new(
            "BACKUP_INVALID",
            format!("La copia no se pudo abrir: {err}"),
        )
    })?;

    let version = inspect(&conn)?;
    if version != expected_version {
        return Err(AppError::new(
            "BACKUP_INVALID",
            format!("La copia quedó en la versión {version} y se esperaba {expected_version}."),
        ));
    }

    Ok(())
}

/// Crea la copia con `VACUUM INTO`: SQLite escribe un archivo consistente
/// aunque la base esté en modo WAL y con la conexión abierta.
fn create(conn: &Connection, data_dir: &str) -> Result<BackupEntry, AppError> {
    let dir = backups_dir(data_dir);
    ensure_dir(&dir)?;

    let expected_version: i64 = conn.query_row("PRAGMA user_version", [], |row| row.get(0))?;

    let base = format!("{PREFIX}{}{SUFFIX}", Local::now().format("%Y%m%d-%H%M%S"));
    let mut target = dir.join(&base);
    let mut attempt = 2;
    while target.exists() {
        let stem = base.trim_end_matches(SUFFIX);
        target = dir.join(format!("{stem}-{attempt}{SUFFIX}"));
        attempt += 1;
        if attempt > 99 {
            return Err(AppError::new(
                "BACKUP_NAME",
                "Hay demasiadas copias con la misma hora. Borra alguna e inténtalo de nuevo.",
            ));
        }
    }

    let destination = target.to_string_lossy().to_string();
    if let Err(err) = conn.execute("VACUUM INTO ?1", [destination.as_str()]) {
        let _ = fs::remove_file(&target);
        return Err(AppError::new(
            "BACKUP_WRITE",
            format!("No se pudo escribir la copia: {err}"),
        ));
    }

    if let Err(err) = validate(&target, expected_version) {
        let _ = fs::remove_file(&target);
        return Err(err);
    }

    let _ = prune(&dir);
    let entry = entry_for(&target)?;
    log::info!("Copia de seguridad creada: {}", entry.file_name);
    Ok(entry)
}

/// Copia página a página `source` sobre la conexión viva. Es la forma segura
/// de restaurar con WAL activo: no hay que cerrar la conexión ni sustituir
/// archivos a mano, y las lecturas de otros hilos quedan bloqueadas por el
/// `Mutex` mientras dura.
fn overwrite(conn: &mut Connection, source: &Connection) -> Result<(), AppError> {
    let backup = rusqlite::backup::Backup::new(source, conn).map_err(|err| {
        AppError::new(
            "BACKUP_RESTORE",
            format!("No se pudo preparar la restauración: {err}"),
        )
    })?;
    backup
        .run_to_completion(64, std::time::Duration::from_millis(25), None)
        .map_err(|err| {
            AppError::new(
                "BACKUP_RESTORE",
                format!("No se pudo restaurar la copia: {err}"),
            )
        })?;
    Ok(())
}

/// Si la restauración falla a mitad, intenta devolver la base al estado
/// anterior con la copia de seguridad que se acaba de crear.
fn rollback(conn: &mut Connection, safety_path: &str) {
    if let Ok(safety) = Connection::open(safety_path) {
        let _ = overwrite(conn, &safety);
    }
}

fn restore(
    conn: &mut Connection,
    data_dir: &str,
    path: &str,
) -> Result<BackupRestoreResult, AppError> {
    let dir = backups_dir(data_dir);
    let target = resolve(&dir, path)?;

    let source = Connection::open_with_flags(
        &target,
        rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
    )
    .map_err(|err| {
        AppError::new(
            "BACKUP_INVALID",
            format!("La copia no se pudo abrir: {err}"),
        )
    })?;

    let version = inspect(&source)?;
    if version > crate::db::CURRENT_VERSION {
        return Err(AppError::new(
            "BACKUP_VERSION",
            format!(
                "La copia usa el esquema {version} y esta versión de Drako Desk solo entiende \
                 hasta el {}. Actualiza la app para restaurarla.",
                crate::db::CURRENT_VERSION
            ),
        ));
    }

    // Red de seguridad: si algo sale mal a mitad, se puede volver atrás.
    let safety = create(conn, data_dir)?;

    if let Err(err) = overwrite(conn, &source) {
        rollback(conn, &safety.path);
        return Err(err);
    }

    // Una copia antigua se migra aquí; una actual no cambia nada.
    if let Err(err) = crate::db::migrate(conn) {
        rollback(conn, &safety.path);
        return Err(err);
    }

    let integrity: String = conn.query_row("PRAGMA integrity_check", [], |row| row.get(0))?;
    if integrity != "ok" {
        rollback(conn, &safety.path);
        return Err(AppError::new(
            "BACKUP_RESTORE",
            "La copia se aplicó pero la base quedó dañada; se restauró el estado anterior.",
        ));
    }

    let restored = entry_for(&target)?;
    log::info!(
        "Copia restaurada: {} (seguridad: {})",
        restored.file_name,
        safety.file_name
    );
    Ok(BackupRestoreResult { restored, safety })
}

fn resolve(dir: &Path, path: &str) -> Result<PathBuf, AppError> {
    let candidate = PathBuf::from(path);
    let name = candidate
        .file_name()
        .and_then(|value| value.to_str())
        .unwrap_or_default();

    if !is_backup_name(name) {
        return Err(AppError::invalid(
            "Ese archivo no es una copia de Drako Desk.",
        ));
    }

    let parent = candidate
        .parent()
        .ok_or_else(|| AppError::invalid("La ruta de la copia no es válida."))?;
    let parent = fs::canonicalize(parent)
        .map_err(|_| AppError::invalid("La ruta de la copia no existe."))?;
    let expected =
        fs::canonicalize(dir).map_err(|_| AppError::invalid("La carpeta de copias no existe."))?;

    if parent != expected {
        return Err(AppError::invalid(
            "Solo se pueden usar copias de la carpeta de Drako Desk.",
        ));
    }

    Ok(expected.join(name))
}

#[tauri::command]
pub fn db_backup_create(state: State<'_, AppState>) -> Result<BackupEntry, AppError> {
    let conn = state.conn()?;
    create(&conn, &state.data_dir)
}

#[tauri::command]
pub fn db_backup_list(state: State<'_, AppState>) -> Result<Vec<BackupEntry>, AppError> {
    list_in(&backups_dir(&state.data_dir))
}

#[tauri::command]
pub fn db_backup_delete(state: State<'_, AppState>, path: String) -> Result<(), AppError> {
    let dir = backups_dir(&state.data_dir);
    let target = resolve(&dir, &path)?;
    fs::remove_file(&target).map_err(|err| {
        AppError::new(
            "BACKUP_DELETE",
            format!("No se pudo borrar la copia: {err}"),
        )
    })?;
    log::info!(
        "Copia de seguridad borrada: {}",
        target
            .file_name()
            .map(|name| name.to_string_lossy().to_string())
            .unwrap_or_default()
    );
    Ok(())
}

/// Restaura una copia sobre la base viva. Crea antes una copia del estado
/// actual y devuelve ambas fichas para que la UI pueda avisar.
#[tauri::command]
pub fn db_backup_restore(
    state: State<'_, AppState>,
    path: String,
) -> Result<BackupRestoreResult, AppError> {
    let mut conn = state.conn()?;
    restore(&mut conn, &state.data_dir, &path)
}

#[tauri::command]
pub fn db_backup_reveal(app: AppHandle, state: State<'_, AppState>) -> Result<(), AppError> {
    let dir = backups_dir(&state.data_dir);
    ensure_dir(&dir)?;
    app.opener()
        .open_path(dir.to_string_lossy().to_string(), None::<&str>)
        .map_err(|err| {
            AppError::new(
                "BACKUP_OPEN",
                format!("No se pudo abrir la carpeta de copias: {err}"),
            )
        })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db;

    fn temp_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "drako-backup-{}-{}-{}",
            name,
            std::process::id(),
            db::new_id()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).expect("carpeta temporal");
        dir
    }

    fn seeded(dir: &Path) -> Connection {
        let conn = db::open(&dir.join("drako.db")).expect("base de prueba");
        conn.execute(
            "INSERT INTO tasks (id, title, status, priority, created_at, updated_at)
             VALUES ('t1', 'Llamar al banco', 'pending', 2, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')",
            [],
        )
        .expect("tarea de prueba");
        conn
    }

    #[test]
    fn la_copia_conserva_los_datos_y_la_version() {
        let dir = temp_dir("datos");
        let conn = seeded(&dir);

        let entry = create(&conn, dir.to_str().unwrap()).expect("copia creada");
        assert!(entry.file_name.starts_with(PREFIX));
        assert!(entry.file_name.ends_with(SUFFIX));
        assert!(entry.size_bytes > 0);

        let copy = Connection::open(&entry.path).expect("copia abierta");
        let count: i64 = copy
            .query_row("SELECT COUNT(*) FROM tasks", [], |row| row.get(0))
            .unwrap();
        let version: i64 = copy
            .query_row("PRAGMA user_version", [], |row| row.get(0))
            .unwrap();
        assert_eq!(count, 1);
        assert_eq!(version, db::CURRENT_VERSION);

        drop(copy);
        drop(conn);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn la_poda_conserva_solo_las_ultimas_diez() {
        let dir = temp_dir("poda");
        let backups = dir.join("backups");
        fs::create_dir_all(&backups).unwrap();

        for day in 1..=12 {
            fs::write(
                backups.join(format!("drako-202601{day:02}-000000.db")),
                b"x",
            )
            .unwrap();
        }

        assert_eq!(prune(&backups).unwrap(), 2);
        let remaining = list_in(&backups).unwrap();
        assert_eq!(remaining.len(), MAX_BACKUPS);
        assert_eq!(remaining[0].file_name, "drako-20260112-000000.db");
        assert_eq!(
            remaining[MAX_BACKUPS - 1].file_name,
            "drako-20260103-000000.db"
        );

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn una_copia_danada_se_rechaza() {
        let dir = temp_dir("danada");
        let path = dir.join("drako-20260101-000000.db");
        fs::write(&path, b"esto no es sqlite").unwrap();

        assert!(validate(&path, 5).is_err());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn no_se_puede_borrar_fuera_de_la_carpeta_de_copias() {
        let dir = temp_dir("ruta");
        let backups = dir.join("backups");
        fs::create_dir_all(&backups).unwrap();

        let outside = dir.join("drako-20260101-000000.db");
        fs::write(&outside, b"x").unwrap();

        assert!(resolve(&backups, outside.to_str().unwrap()).is_err());
        assert!(resolve(&backups, "C:\\Windows\\system32\\config\\SAM").is_err());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn la_restauracion_recupera_los_datos_y_guarda_el_estado_anterior() {
        let dir = temp_dir("restaurar");
        let mut conn = seeded(&dir);

        let entry = create(&conn, dir.to_str().unwrap()).expect("copia creada");

        // Después de la copia la base cambia: se borra t1 y se crea t2.
        conn.execute("DELETE FROM tasks WHERE id = 't1'", [])
            .unwrap();
        conn.execute(
            "INSERT INTO tasks (id, title, status, priority, created_at, updated_at)
             VALUES ('t2', 'Tarea posterior', 'pending', 1, '2026-01-02T00:00:00.000Z', '2026-01-02T00:00:00.000Z')",
            [],
        )
        .unwrap();

        let result =
            restore(&mut conn, dir.to_str().unwrap(), &entry.path).expect("restauración");

        let t1: i64 = conn
            .query_row("SELECT COUNT(*) FROM tasks WHERE id = 't1'", [], |row| {
                row.get(0)
            })
            .unwrap();
        let t2: i64 = conn
            .query_row("SELECT COUNT(*) FROM tasks WHERE id = 't2'", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(t1, 1, "la copia recupera la tarea original");
        assert_eq!(t2, 0, "los cambios posteriores desaparecen");
        assert_eq!(result.restored.file_name, entry.file_name);

        // La red de seguridad conserva justo el estado que se sustituyó.
        let safety = Connection::open(&result.safety.path).expect("copia de seguridad");
        let safety_t2: i64 = safety
            .query_row("SELECT COUNT(*) FROM tasks WHERE id = 't2'", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(safety_t2, 1);

        drop(safety);
        drop(conn);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn una_copia_de_una_version_mas_nueva_no_se_restaura() {
        let dir = temp_dir("version");
        let mut conn = seeded(&dir);
        let entry = create(&conn, dir.to_str().unwrap()).expect("copia creada");

        {
            let copy = Connection::open(&entry.path).expect("copia abierta");
            copy.pragma_update(None, "user_version", db::CURRENT_VERSION + 1)
                .unwrap();
        }

        let err = restore(&mut conn, dir.to_str().unwrap(), &entry.path).unwrap_err();
        assert_eq!(err.code, "BACKUP_VERSION");

        // La base viva no se tocó.
        let count: i64 = conn
            .query_row("SELECT COUNT(*) FROM tasks", [], |row| row.get(0))
            .unwrap();
        assert_eq!(count, 1);

        drop(conn);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn una_copia_danada_no_toca_la_base_viva() {
        let dir = temp_dir("restaurar-danada");
        let mut conn = seeded(&dir);
        let backups = dir.join("backups");
        fs::create_dir_all(&backups).unwrap();
        let bad = backups.join("drako-20260101-000000.db");
        fs::write(&bad, b"esto no es sqlite").unwrap();

        let err = restore(&mut conn, dir.to_str().unwrap(), bad.to_str().unwrap()).unwrap_err();
        assert_eq!(err.code, "BACKUP_INVALID");

        let count: i64 = conn
            .query_row("SELECT COUNT(*) FROM tasks", [], |row| row.get(0))
            .unwrap();
        assert_eq!(count, 1);

        drop(conn);
        let _ = fs::remove_dir_all(&dir);
    }
}
