use chrono::{Duration, NaiveDate};
use rusqlite::{params, Connection, OptionalExtension};
use tauri::State;

use crate::db;
use crate::error::AppError;
use crate::extraction::ParsedMemory;
use crate::models::{Memory, MemoryPatch};
use crate::state::AppState;
use crate::validation::{
    memory_expired, normalize_memory_kind, validate_memory_content, validate_memory_expiry,
};

const COLUMNS: &str = "id, kind, content, source, source_ref, status, confidence, expires_at, \
     created_at, updated_at";

fn row_to_memory(row: &rusqlite::Row<'_>, today: NaiveDate) -> rusqlite::Result<Memory> {
    let kind: String = row.get(1)?;
    let expires_at: Option<String> = row.get(7)?;
    let expired = memory_expired(&kind, expires_at.as_deref(), today);

    Ok(Memory {
        id: row.get(0)?,
        kind,
        content: row.get(2)?,
        source: row.get(3)?,
        source_ref: row.get(4)?,
        status: row.get(5)?,
        confidence: row.get(6)?,
        expires_at,
        expired,
        created_at: row.get(8)?,
        updated_at: row.get(9)?,
    })
}

fn fetch(conn: &Connection, id: &str, today: NaiveDate) -> Result<Memory, AppError> {
    conn.query_row(
        &format!("SELECT {COLUMNS} FROM memories WHERE id = ?1"),
        params![id],
        |row| row_to_memory(row, today),
    )
    .optional()?
    .ok_or_else(|| AppError::not_found("la memoria"))
}

fn required_kind(value: Option<&str>) -> Result<&'static str, AppError> {
    normalize_memory_kind(value)
        .ok_or_else(|| AppError::invalid("Tipo de memoria no válido. Usa preferencia, dato o temporal."))
}

pub(crate) fn prompt_lines(conn: &Connection, today: NaiveDate) -> Result<Vec<String>, AppError> {
    let today = today.format("%Y-%m-%d").to_string();
    let mut stmt = conn.prepare(
        "SELECT content FROM memories
         WHERE status = 'confirmed'
           AND (expires_at IS NULL OR expires_at >= ?1)
         ORDER BY updated_at DESC
         LIMIT 40",
    )?;
    let rows = stmt.query_map(params![today], |row| row.get::<_, String>(0))?;

    let mut lines = Vec::new();
    for row in rows {
        lines.push(row?);
    }
    Ok(lines)
}

/// Convierte las propuestas de la IA en recuerdos pendientes. Nunca se
/// confirman solos: el usuario decide en Ajustes o en el chat.
pub(crate) fn insert_candidates(
    conn: &Connection,
    candidates: &[ParsedMemory],
    source_ref: &str,
) -> Result<Vec<Memory>, AppError> {
    let today = db::today_local();
    let now = db::now_iso();
    let mut created = Vec::new();

    for candidate in candidates {
        let duplicate: i64 = conn.query_row(
            "SELECT COUNT(*) FROM memories
             WHERE lower(content) = lower(?1) AND status IN ('confirmed', 'pending')",
            params![candidate.content],
            |row| row.get(0),
        )?;
        if duplicate > 0 {
            continue;
        }

        let id = db::new_id();
        conn.execute(
            "INSERT INTO memories
                (id, kind, content, source, source_ref, status, confidence, expires_at, created_at, updated_at)
             VALUES (?1, ?2, ?3, 'ai', ?4, 'pending', ?5, ?6, ?7, ?7)",
            params![
                id,
                candidate.kind,
                candidate.content,
                source_ref,
                candidate.confidence,
                candidate.expires_at,
                now,
            ],
        )?;
        created.push(fetch(conn, &id, today)?);
    }

    Ok(created)
}

/// Elimina recuerdos temporales que caducaron hace más de 30 días. Se
/// ejecuta al arrancar para que la tabla no crezca sin límite.
pub(crate) fn cleanup_stale_expired(
    conn: &Connection,
    today: NaiveDate,
) -> Result<usize, AppError> {
    let cutoff = (today - Duration::days(30)).format("%Y-%m-%d").to_string();
    let removed = conn.execute(
        "DELETE FROM memories
         WHERE kind = 'temporary' AND expires_at IS NOT NULL AND expires_at < ?1",
        params![cutoff],
    )?;
    Ok(removed)
}

#[tauri::command]
pub fn memories_list(state: State<'_, AppState>) -> Result<Vec<Memory>, AppError> {
    let conn = state.conn()?;
    let today = db::today_local();
    let mut stmt = conn.prepare(&format!(
        "SELECT {COLUMNS} FROM memories
         ORDER BY (status = 'pending') DESC, updated_at DESC
         LIMIT 300"
    ))?;
    let rows = stmt.query_map([], |row| row_to_memory(row, today))?;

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
    expires_at: Option<String>,
) -> Result<Memory, AppError> {
    let today = db::today_local();
    let kind = required_kind(kind.as_deref())?;
    let content = validate_memory_content(&content)?;
    let expires_at = validate_memory_expiry(kind, expires_at, today)?;

    let id = db::new_id();
    let now = db::now_iso();

    let conn = state.conn()?;
    conn.execute(
        "INSERT INTO memories
            (id, kind, content, source, source_ref, status, confidence, expires_at, created_at, updated_at)
         VALUES (?1, ?2, ?3, 'manual', NULL, 'confirmed', NULL, ?4, ?5, ?5)",
        params![id, kind, content, expires_at, now],
    )?;

    fetch(&conn, &id, today)
}

#[tauri::command]
pub fn memories_update(
    state: State<'_, AppState>,
    id: String,
    patch: MemoryPatch,
) -> Result<Memory, AppError> {
    let today = db::today_local();
    let conn = state.conn()?;
    let current = fetch(&conn, &id, today)?;

    let kind = match patch.kind.as_deref() {
        Some(value) => required_kind(Some(value))?.to_string(),
        None => current.kind.clone(),
    };
    let content = match patch.content {
        Some(value) => validate_memory_content(&value)?,
        None => current.content.clone(),
    };
    let expires_at = if kind != "temporary" || patch.clear_expires_at {
        None
    } else if patch.expires_at.is_some() {
        patch.expires_at
    } else {
        current.expires_at.clone()
    };
    let expires_at = validate_memory_expiry(&kind, expires_at, today)?;
    let now = db::now_iso();

    conn.execute(
        "UPDATE memories SET kind = ?2, content = ?3, expires_at = ?4, updated_at = ?5
         WHERE id = ?1",
        params![id, kind, content, expires_at, now],
    )?;

    fetch(&conn, &id, today)
}

#[tauri::command]
pub fn memories_confirm(state: State<'_, AppState>, id: String) -> Result<Memory, AppError> {
    let today = db::today_local();
    let conn = state.conn()?;
    let now = db::now_iso();
    let changed = conn.execute(
        "UPDATE memories SET status = 'confirmed', updated_at = ?2 WHERE id = ?1",
        params![id, now],
    )?;
    if changed == 0 {
        return Err(AppError::not_found("la memoria"));
    }
    fetch(&conn, &id, today)
}

#[tauri::command]
pub fn memories_discard(state: State<'_, AppState>, id: String) -> Result<(), AppError> {
    let conn = state.conn()?;
    let removed = conn.execute(
        "DELETE FROM memories WHERE id = ?1 AND status = 'pending'",
        params![id],
    )?;
    if removed == 0 {
        return Err(AppError::invalid(
            "Solo se pueden descartar recuerdos pendientes de revisión.",
        ));
    }
    Ok(())
}

#[tauri::command]
pub fn memories_delete(state: State<'_, AppState>, id: String) -> Result<(), AppError> {
    let conn = state.conn()?;
    conn.execute("DELETE FROM memories WHERE id = ?1", params![id])?;
    Ok(())
}

#[tauri::command]
pub fn memories_cleanup_expired(state: State<'_, AppState>) -> Result<usize, AppError> {
    let conn = state.conn()?;
    let today = db::today_local().format("%Y-%m-%d").to_string();
    let removed = conn.execute(
        "DELETE FROM memories
         WHERE kind = 'temporary' AND expires_at IS NOT NULL AND expires_at < ?1",
        params![today],
    )?;
    Ok(removed)
}
