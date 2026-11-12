use rusqlite::{params, Connection, OptionalExtension};
use tauri::State;

use crate::db;
use crate::error::AppError;
use crate::models::{NewTask, Task, TaskPatch, TaskRef};
use crate::state::AppState;
use crate::validation::{validate_due, validate_notes, validate_title};

pub(crate) const COLUMNS: &str = "id, title, notes, status, priority, due_date, due_time, source, \
     created_at, updated_at, completed_at";

pub(crate) fn row_to_task(row: &rusqlite::Row<'_>) -> rusqlite::Result<Task> {
    Ok(Task {
        id: row.get(0)?,
        title: row.get(1)?,
        notes: row.get(2)?,
        status: row.get(3)?,
        priority: row.get(4)?,
        due_date: row.get(5)?,
        due_time: row.get(6)?,
        source: row.get(7)?,
        created_at: row.get(8)?,
        updated_at: row.get(9)?,
        completed_at: row.get(10)?,
    })
}

pub(crate) fn fetch(conn: &Connection, id: &str) -> Result<Task, AppError> {
    conn.query_row(
        &format!("SELECT {COLUMNS} FROM tasks WHERE id = ?1"),
        params![id],
        row_to_task,
    )
    .optional()?
    .ok_or_else(|| AppError::not_found("la tarea"))
}

/// Crea una tarea validando todos los campos en un único punto. La usan
/// tanto el formulario manual como las propuestas confirmadas de la IA.
pub(crate) fn create_task(
    conn: &Connection,
    title: &str,
    notes: Option<String>,
    priority: i64,
    due_date: Option<String>,
    due_time: Option<String>,
    source: &str,
) -> Result<Task, AppError> {
    let title = validate_title(title)?;
    let notes = validate_notes(notes)?;
    let (due_date, due_time) = validate_due(due_date, due_time)?;
    let priority = priority.clamp(0, 2);
    let source = match source {
        "ai" => "ai",
        _ => "manual",
    };

    let id = db::new_id();
    let now = db::now_iso();

    conn.execute(
        "INSERT INTO tasks (id, title, notes, status, priority, due_date, due_time, source, created_at, updated_at)
         VALUES (?1, ?2, ?3, 'pending', ?4, ?5, ?6, ?7, ?8, ?8)",
        params![id, title, notes, priority, due_date, due_time, source, now],
    )?;

    fetch(conn, &id)
}

/// Reemplaza los valores editables de una tarea. Se usa para la edición
/// manual y para las acciones de IA, que siempre parten de una tarea real.
pub(crate) fn apply_values(
    conn: &Connection,
    id: &str,
    title: &str,
    notes: Option<String>,
    priority: i64,
    due_date: Option<String>,
    due_time: Option<String>,
) -> Result<Task, AppError> {
    let title = validate_title(title)?;
    let notes = validate_notes(notes)?;
    let (due_date, due_time) = validate_due(due_date, due_time)?;
    let priority = priority.clamp(0, 2);
    let now = db::now_iso();

    let changed = conn.execute(
        "UPDATE tasks SET title = ?2, notes = ?3, priority = ?4, due_date = ?5,
                          due_time = ?6, updated_at = ?7,
                          -- Si cambia la hora, el recordatorio vuelve a estar
                          -- pendiente; si solo cambia el título, se conserva.
                          reminded_at = CASE
                              WHEN due_date IS NOT ?5 OR due_time IS NOT ?6
                              THEN NULL ELSE reminded_at END,
                          snoozed_until = CASE
                              WHEN due_date IS NOT ?5 OR due_time IS NOT ?6
                              THEN NULL ELSE snoozed_until END
         WHERE id = ?1",
        params![id, title, notes, priority, due_date, due_time, now],
    )?;
    if changed == 0 {
        return Err(AppError::not_found("la tarea"));
    }

    fetch(conn, id)
}

pub(crate) fn set_completed(
    conn: &Connection,
    id: &str,
    completed: bool,
) -> Result<Task, AppError> {
    let now = db::now_iso();
    let (status, completed_at) = if completed {
        ("done", Some(now.clone()))
    } else {
        ("pending", None)
    };

    let changed = conn.execute(
        "UPDATE tasks SET status = ?2, completed_at = ?3, updated_at = ?4 WHERE id = ?1",
        params![id, status, completed_at, now],
    )?;
    if changed == 0 {
        return Err(AppError::not_found("la tarea"));
    }

    fetch(conn, id)
}

/// Tareas pendientes que la IA puede actualizar o completar. Nunca se
/// ofrece la lista completa: solo lo que sigue abierto.
pub(crate) fn pending_refs(conn: &Connection, limit: usize) -> Result<Vec<TaskRef>, AppError> {
    let mut stmt = conn.prepare(
        "SELECT id, title, due_date, due_time FROM tasks
         WHERE status = 'pending'
         ORDER BY priority DESC,
                  CASE WHEN due_date IS NULL THEN 1 ELSE 0 END,
                  due_date ASC,
                  created_at DESC
         LIMIT ?1",
    )?;
    let rows = stmt.query_map(params![limit as i64], |row| {
        Ok(TaskRef {
            id: row.get(0)?,
            title: row.get(1)?,
            due_date: row.get(2)?,
            due_time: row.get(3)?,
        })
    })?;

    let mut tasks = Vec::new();
    for row in rows {
        tasks.push(row?);
    }
    Ok(tasks)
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
                  due_time ASC,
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
    let conn = state.conn()?;
    create_task(
        &conn,
        &input.title,
        input.notes,
        input.priority.unwrap_or(1),
        input.due_date,
        input.due_time,
        "manual",
    )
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
        task.notes = validate_notes(Some(notes))?;
    }
    if let Some(priority) = patch.priority {
        task.priority = priority.clamp(0, 2);
    }

    let due_date = if patch.clear_due_date {
        None
    } else {
        patch.due_date.or(task.due_date)
    };
    let due_time = if patch.clear_due_date || patch.clear_due_time {
        None
    } else {
        patch.due_time.or(task.due_time)
    };

    apply_values(
        &conn,
        &id,
        &task.title,
        task.notes,
        task.priority,
        due_date,
        due_time,
    )
}

#[tauri::command]
pub fn tasks_toggle(state: State<'_, AppState>, id: String) -> Result<Task, AppError> {
    let conn = state.conn()?;
    let task = fetch(&conn, &id)?;
    set_completed(&conn, &id, task.status != "done")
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
