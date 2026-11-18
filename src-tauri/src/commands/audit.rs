use rusqlite::{params, Connection};
use serde::Serialize;
use tauri::State;

use crate::error::AppError;
use crate::state::AppState;

/// El registro es local y acotado: conserva las últimas 500 acciones para que
/// no crezca sin límite ni se convierta en un historial eterno.
pub const MAX_LOG_ENTRIES: i64 = 500;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ActionEntry {
    pub id: String,
    /// `open_path`, `launch_app` o `list_dir`.
    pub kind: String,
    pub target: String,
    pub detail: Option<String>,
    /// `ok`, `denied` o `error`.
    pub result: String,
    pub created_at: String,
}

/// Guarda una acción sobre Windows. Nunca hace fallar la acción principal: si
/// el registro no se puede escribir, se ignora (la app sigue funcionando).
pub(crate) fn record(
    conn: &Connection,
    kind: &str,
    target: &str,
    detail: Option<&str>,
    result: &str,
) -> Result<(), AppError> {
    conn.execute(
        "INSERT INTO action_log (id, kind, target, detail, result, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        params![
            crate::db::new_id(),
            kind,
            target,
            detail,
            result,
            crate::db::now_iso()
        ],
    )?;
    // Poda barata: solo borra cuando el registro supera el límite.
    conn.execute(
        "DELETE FROM action_log WHERE id NOT IN (
             SELECT id FROM action_log ORDER BY created_at DESC, rowid DESC LIMIT ?1
         )",
        params![MAX_LOG_ENTRIES],
    )?;
    Ok(())
}

pub(crate) fn list(conn: &Connection, limit: i64) -> Result<Vec<ActionEntry>, AppError> {
    let limit = limit.clamp(1, MAX_LOG_ENTRIES);
    let mut stmt = conn.prepare(
        "SELECT id, kind, target, detail, result, created_at
         FROM action_log
         ORDER BY created_at DESC, rowid DESC
         LIMIT ?1",
    )?;
    let rows = stmt.query_map(params![limit], |row| {
        Ok(ActionEntry {
            id: row.get(0)?,
            kind: row.get(1)?,
            target: row.get(2)?,
            detail: row.get(3)?,
            result: row.get(4)?,
            created_at: row.get(5)?,
        })
    })?;
    Ok(rows.collect::<Result<Vec<_>, _>>()?)
}

/// Las últimas 100 acciones, que es lo que muestra Ajustes → Datos.
#[tauri::command]
pub fn audit_list(state: State<'_, AppState>) -> Result<Vec<ActionEntry>, AppError> {
    let conn = state.conn()?;
    list(&conn, 100)
}

#[tauri::command]
pub fn audit_clear(state: State<'_, AppState>) -> Result<usize, AppError> {
    let conn = state.conn()?;
    Ok(conn.execute("DELETE FROM action_log", [])?)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::{Path, PathBuf};

    fn test_conn() -> (Connection, PathBuf) {
        let path = std::env::temp_dir().join(format!("drako-audit-{}.db", crate::db::new_id()));
        let conn = crate::db::open(&path).expect("base de prueba");
        (conn, path)
    }

    fn cleanup(path: &Path) {
        for suffix in ["", "-wal", "-shm"] {
            let _ = std::fs::remove_file(format!("{}{}", path.display(), suffix));
        }
    }

    #[test]
    fn registra_y_lista_de_la_mas_reciente_a_la_mas_antigua() {
        let (conn, path) = test_conn();

        record(&conn, "open_path", r"C:\Uno", None, "ok").expect("uno");
        record(&conn, "launch_app", r"C:\Dos.lnk", None, "ok").expect("dos");
        record(
            &conn,
            "open_path",
            r"C:\Tres",
            Some("fuera de las carpetas"),
            "error",
        )
        .expect("tres");

        let entries = list(&conn, 10).expect("listar");
        assert_eq!(entries.len(), 3);
        assert_eq!(entries[0].target, r"C:\Tres");
        assert_eq!(entries[0].result, "error");
        assert_eq!(entries[0].detail.as_deref(), Some("fuera de las carpetas"));
        assert_eq!(entries[1].target, r"C:\Dos.lnk");
        assert_eq!(entries[1].kind, "launch_app");
        assert_eq!(entries[2].target, r"C:\Uno");

        drop(conn);
        cleanup(&path);
    }

    #[test]
    fn conserva_solo_las_ultimas_acciones() {
        let (conn, path) = test_conn();

        for index in 0..(MAX_LOG_ENTRIES + 5) {
            record(&conn, "open_path", &format!("C:\\{index}"), None, "ok").expect("registro");
        }

        let entries = list(&conn, MAX_LOG_ENTRIES).expect("listar");
        assert_eq!(entries.len() as i64, MAX_LOG_ENTRIES);
        // La más reciente sigue estando y la más vieja ya no.
        assert_eq!(entries[0].target, format!("C:\\{}", MAX_LOG_ENTRIES + 4));
        assert!(!entries.iter().any(|entry| entry.target == "C:\\0"));

        drop(conn);
        cleanup(&path);
    }

    #[test]
    fn borra_todo_el_registro() {
        let (conn, path) = test_conn();

        record(&conn, "open_path", r"C:\Uno", None, "ok").expect("uno");
        record(&conn, "launch_app", r"C:\Dos.lnk", None, "denied").expect("dos");

        let removed = conn.execute("DELETE FROM action_log", []).expect("borrar");
        assert_eq!(removed, 2);
        assert!(list(&conn, 10).expect("listar").is_empty());

        drop(conn);
        cleanup(&path);
    }

    #[test]
    fn el_limite_de_la_consulta_se_respeta() {
        let (conn, path) = test_conn();

        for index in 0..8 {
            record(&conn, "open_path", &format!("C:\\{index}"), None, "ok").expect("registro");
        }

        assert_eq!(list(&conn, 3).expect("listar").len(), 3);
        assert_eq!(list(&conn, 0).expect("mínimo").len(), 1);

        drop(conn);
        cleanup(&path);
    }
}
