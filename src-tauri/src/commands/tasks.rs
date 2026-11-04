use chrono::NaiveDate;
use rusqlite::{params, Connection, OptionalExtension};
use tauri::State;

use crate::db;
use crate::error::AppError;
use crate::models::{NewTask, Task, TaskPatch};
use crate::state::AppState;

const COLUMNS: &str =
    "id, title, notes, status, priority, due_date, created_at, updated_at, completed_at";

fn row_to_task(row: &rusqlite::Row<'_>) -> rusqlite::Result<Task> {
    Ok(Task {
        id: row.get(0)?,
        title: row.get(1)?,
        notes: row.get(2)?,
        status: row.get(3)?,
        priority: row.get(4)?,
        due_date: row.get(5)?,
        created_at: row.get(6)?,
        updated_at: row.get(7)?,
        completed_at: row.get(8)?,
    })
}

fn fetch(conn: &Connection, id: &str) -> Result<Task, AppError> {
    conn.query_row(
        &format!("SELECT {COLUMNS} FROM tasks WHERE id = ?1"),
        params![id],
        row_to_task,
    )
    .optional()?
    .ok_or_else(|| AppError::not_found("la tarea"))
}

fn validate_title(title: &str) -> Result<String, AppError> {
    let trimmed = title.trim();
    if trimmed.is_empty() {
        return Err(AppError::invalid(
            "El título de la tarea no puede estar vacío.",
        ));
    }
    if trimmed.chars().count() > 500 {
        return Err(AppError::invalid(
            "El título es demasiado largo (máximo 500 caracteres).",
        ));
    }
    Ok(trimmed.to_string())
}

fn validate_day(day: Option<String>) -> Result<Option<String>, AppError> {
    match day {
        None => Ok(None),
        Some(value) if value.trim().is_empty() => Ok(None),
        Some(value) => {
            NaiveDate::parse_from_str(value.trim(), "%Y-%m-%d")
                .map_err(|_| AppError::invalid("La fecha debe tener el formato AAAA-MM-DD."))?;
            Ok(Some(value.trim().to_string()))
        }
    }
}

#[tauri::command]
pub fn tasks_list(state: State<'_, AppState>) -> Result<Vec<Task>, AppError> {
    let conn = state.conn()?;
    let mut stmt = conn.prepare(&format!(
        "SELECT {COLUMNS} FROM tasks
         ORDER BY (status = 'done') ASC,
                  priority DESC,
                  CASE WHEN due_date IS NULL THEN 1 ELSE 0 END,
                  due_date ASC,
                  created_at DESC"
    ))?;
    let rows = stmt.query_map([], row_to_task)?;
    let mut tasks = Vec::new();
    for row in rows {
        tasks.push(row?);
    }
    Ok(tasks)
}

#[tauri::command]
pub fn tasks_create(state: State<'_, AppState>, input: NewTask) -> Result<Task, AppError> {
    let title = validate_title(&input.title)?;
    let due_date = validate_day(input.due_date)?;
    let priority = input.priority.unwrap_or(1).clamp(0, 2);
    let notes = input.notes.and_then(|value| {
        if value.trim().is_empty() {
            None
        } else {
            Some(value.trim().to_string())
        }
    });

    let id = db::new_id();
    let now = db::now_iso();

    let conn = state.conn()?;
    conn.execute(
        "INSERT INTO tasks (id, title, notes, status, priority, due_date, created_at, updated_at)
         VALUES (?1, ?2, ?3, 'pending', ?4, ?5, ?6, ?6)",
        params![id, title, notes, priority, due_date, now],
    )?;

    fetch(&conn, &id)
}

#[tauri::command]
pub fn tasks_update(
    state: State<'_, AppState>,
    id: String,
    patch: TaskPatch,
) -> Result<Task, AppError> {
    let conn = state.conn()?;
    let mut task = fetch(&conn, &id)?;

    if let Some(title) = patch.title {
        task.title = validate_title(&title)?;
    }
    if let Some(notes) = patch.notes {
        task.notes = if notes.trim().is_empty() {
            None
        } else {
            Some(notes.trim().to_string())
        };
    }
    if let Some(priority) = patch.priority {
        task.priority = priority.clamp(0, 2);
    }
    if patch.clear_due_date {
        task.due_date = None;
    } else if let Some(due_date) = patch.due_date {
        task.due_date = validate_day(Some(due_date))?;
    }

    task.updated_at = db::now_iso();

    conn.execute(
        "UPDATE tasks SET title = ?2, notes = ?3, priority = ?4, due_date = ?5, updated_at = ?6
         WHERE id = ?1",
        params![
            task.id,
            task.title,
            task.notes,
            task.priority,
            task.due_date,
            task.updated_at
        ],
    )?;

    fetch(&conn, &id)
}

#[tauri::command]
pub fn tasks_toggle(state: State<'_, AppState>, id: String) -> Result<Task, AppError> {
    let conn = state.conn()?;
    let task = fetch(&conn, &id)?;
    let now = db::now_iso();

    let (status, completed_at) = if task.status == "done" {
        ("pending", None)
    } else {
        ("done", Some(now.clone()))
    };

    conn.execute(
        "UPDATE tasks SET status = ?2, completed_at = ?3, updated_at = ?4 WHERE id = ?1",
        params![id, status, completed_at, now],
    )?;

    fetch(&conn, &id)
}

#[tauri::command]
pub fn tasks_delete(state: State<'_, AppState>, id: String) -> Result<(), AppError> {
    let conn = state.conn()?;
    conn.execute("DELETE FROM tasks WHERE id = ?1", params![id])?;
    Ok(())
}

#[tauri::command]
pub fn tasks_clear_completed(state: State<'_, AppState>) -> Result<usize, AppError> {
    let conn = state.conn()?;
    let removed = conn.execute("DELETE FROM tasks WHERE status = 'done'", [])?;
    Ok(removed)
}
