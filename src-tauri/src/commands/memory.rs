use rusqlite::params;
use tauri::State;

use crate::db;
use crate::error::AppError;
use crate::models::Memory;
use crate::state::AppState;

#[tauri::command]
pub fn memories_list(state: State<'_, AppState>) -> Result<Vec<Memory>, AppError> {
    let conn = state.conn()?;
    let mut stmt = conn.prepare(
        "SELECT id, kind, content, created_at FROM memories ORDER BY created_at DESC LIMIT 200",
    )?;

    let rows = stmt.query_map([], |row| {
        Ok(Memory {
            id: row.get(0)?,
            kind: row.get(1)?,
            content: row.get(2)?,
            created_at: row.get(3)?,
        })
    })?;

    let mut memories = Vec::new();
    for row in rows {
        memories.push(row?);
    }
    Ok(memories)
}

#[tauri::command]
pub fn memories_add(
    state: State<'_, AppState>,
    content: String,
    kind: Option<String>,
) -> Result<Memory, AppError> {
    let content = content.trim();
    if content.is_empty() {
        return Err(AppError::invalid(
            "La nota de memoria no puede estar vacía.",
        ));
    }
    if content.chars().count() > 2000 {
        return Err(AppError::invalid(
            "La nota es demasiado larga (máximo 2000 caracteres).",
        ));
    }

    let id = db::new_id();
    let now = db::now_iso();
    let kind = kind.unwrap_or_else(|| "nota".to_string());

    let conn = state.conn()?;
    conn.execute(
        "INSERT INTO memories (id, kind, content, created_at) VALUES (?1, ?2, ?3, ?4)",
        params![id, kind, content, now],
    )?;

    Ok(Memory {
        id,
        kind,
        content: content.to_string(),
        created_at: now,
    })
}

#[tauri::command]
pub fn memories_delete(state: State<'_, AppState>, id: String) -> Result<(), AppError> {
    let conn = state.conn()?;
    conn.execute("DELETE FROM memories WHERE id = ?1", params![id])?;
    Ok(())
}
