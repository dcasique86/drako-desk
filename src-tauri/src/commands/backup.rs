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
/// conserva el esquema esperado. Una copia que no pasa esto no se deja en
/// disco: sería una falsa sensación de seguridad.
fn validate(path: &Path, expected_version: i64) -> Result<(), AppError> {
    let conn = Connection::open(path).map_err(|err| {
        AppError::new(
            "BACKUP_INVALID",
            format!("La copia no se pudo abrir: {err}"),
        )
    })?;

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
    if version != expected_version {
        return Err(AppError::new(
            "BACKUP_INVALID",
            format!("La copia quedó en la versión {version} y se esperaba {expected_version}."),
        ));
    }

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
    entry_for(&target)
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
            "Solo se pueden borrar copias de la carpeta de Drako Desk.",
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
    })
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
        assert_eq!(version, 5);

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
}
