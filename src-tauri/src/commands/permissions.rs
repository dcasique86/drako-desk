use std::collections::HashMap;

use rusqlite::params;
use tauri::State;

use crate::db;
use crate::error::AppError;
use crate::state::AppState;

#[tauri::command]
pub fn permissions_list(state: State<'_, AppState>) -> Result<HashMap<String, bool>, AppError> {
    let conn = state.conn()?;
    let mut stmt = conn.prepare("SELECT key, granted FROM permissions")?;
    let rows = stmt.query_map([], |row| {
        Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)? != 0))
    })?;

    let mut map = HashMap::new();
    for row in rows {
        let (key, granted) = row?;
        map.insert(key, granted);
    }

    // Garantiza que la UI siempre recibe todas las llaves conocidas.
    for key in db::PERMISSION_KEYS {
        map.entry(key.to_string()).or_insert(false);
    }

    Ok(map)
}

#[tauri::command]
pub fn permissions_set(
    state: State<'_, AppState>,
    key: String,
    granted: bool,
) -> Result<(), AppError> {
    if !db::PERMISSION_KEYS.contains(&key.as_str()) {
        return Err(AppError::invalid("Permiso desconocido."));
    }

    let conn = state.conn()?;
    conn.execute(
        "INSERT INTO permissions (key, granted, updated_at) VALUES (?1, ?2, ?3)
         ON CONFLICT(key) DO UPDATE SET granted = excluded.granted, updated_at = excluded.updated_at",
        params![key, if granted { 1 } else { 0 }, db::now_iso()],
    )?;
    Ok(())
}
