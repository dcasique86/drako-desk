use chrono::{DateTime, Datelike, Duration, Local, NaiveTime};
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

/// Calcula la nueva fecha y hora para cada posposición. Se hace en hora
/// local y con valores cerrados: el frontend nunca inventa una fecha.
fn defer_target(preset: &str, now: DateTime<Local>) -> Result<(String, String), AppError> {
    let at = |hour: u32, minute: u32| {
        NaiveTime::from_hms_opt(hour, minute, 0).expect("hora de posposición válida")
    };

    let (date, time) = match preset {
        "hour" => {
            let target = now + Duration::hours(1);
            (target.date_naive(), target.time())
        }
        "tonight" => {
            let tonight = at(20, 0);
            let date = if now.time() >= tonight {
                now.date_naive() + Duration::days(1)
            } else {
                now.date_naive()
            };
            (date, tonight)
        }
        "tomorrow" => (now.date_naive() + Duration::days(1), at(9, 0)),
        "weekend" => {
            let to_saturday = (5 - now.weekday().num_days_from_monday() as i64).rem_euclid(7);
            let mut date = now.date_naive() + Duration::days(to_saturday);
            let morning = at(10, 0);
            if date == now.date_naive() && now.time() >= morning {
                // Sábado por la tarde: lo que queda del fin de semana es domingo.
                date += Duration::days(1);
            }
            (date, morning)
        }
        _ => return Err(AppError::invalid("Posposición no válida.")),
    };

    Ok((
        date.format("%Y-%m-%d").to_string(),
        time.format("%H:%M").to_string(),
    ))
}

/// Pospone la tarea a un momento conocido y vuelve a habilitar el
/// recordatorio. No cambia el estado: una tarea pendiente sigue pendiente.
#[tauri::command]
pub fn tasks_defer(
    state: State<'_, AppState>,
    id: String,
    preset: String,
) -> Result<Task, AppError> {
    let (due_date, due_time) = defer_target(&preset, Local::now())?;
    let conn = state.conn()?;
    let now = db::now_iso();

    let changed = conn.execute(
        "UPDATE tasks SET due_date = ?2, due_time = ?3, reminded_at = NULL,
                          snoozed_until = NULL, updated_at = ?4
         WHERE id = ?1",
        params![id, due_date, due_time, now],
    )?;
    if changed == 0 {
        return Err(AppError::not_found("la tarea"));
    }

    fetch(&conn, &id)
}

/// Devuelve la tarea borrada para poder deshacer desde el aviso.
#[tauri::command]
pub fn tasks_delete(state: State<'_, AppState>, id: String) -> Result<Task, AppError> {
    let conn = state.conn()?;
    let task = fetch(&conn, &id)?;
    conn.execute("DELETE FROM tasks WHERE id = ?1", params![id])?;
    Ok(task)
}

/// Reinserta una tarea borrada con el mismo id. Si el id ya existe, se
/// devuelve la fila actual: deshacer dos veces nunca duplica.
#[tauri::command]
pub fn tasks_restore(state: State<'_, AppState>, task: Task) -> Result<Task, AppError> {
    let title = validate_title(&task.title)?;
    let notes = validate_notes(task.notes)?;
    let (due_date, due_time) = validate_due(task.due_date, task.due_time)?;
    let status = match task.status.as_str() {
        "pending" | "done" => task.status.clone(),
        _ => return Err(AppError::invalid("Estado de tarea no válido.")),
    };
    let priority = task.priority.clamp(0, 2);
    let source = if task.source == "ai" { "ai" } else { "manual" };
    let created_at = if task.created_at.is_empty() {
        db::now_iso()
    } else {
        task.created_at.clone()
    };
    let updated_at = if task.updated_at.is_empty() {
        db::now_iso()
    } else {
        task.updated_at.clone()
    };

    let conn = state.conn()?;
    conn.execute(
        "INSERT INTO tasks (id, title, notes, status, priority, due_date, due_time,
                            source, created_at, updated_at, completed_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)
         ON CONFLICT(id) DO NOTHING",
        params![
            task.id,
            title,
            notes,
            status,
            priority,
            due_date,
            due_time,
            source,
            created_at,
            updated_at,
            task.completed_at
        ],
    )?;

    fetch(&conn, &task.id)
}

#[tauri::command]
pub fn tasks_clear_completed(state: State<'_, AppState>) -> Result<usize, AppError> {
    let conn = state.conn()?;
    let removed = conn.execute("DELETE FROM tasks WHERE status = 'done'", [])?;
    Ok(removed)
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::TimeZone;

    fn local(year: i32, month: u32, day: u32, hour: u32, minute: u32) -> DateTime<Local> {
        Local
            .with_ymd_and_hms(year, month, day, hour, minute, 0)
            .single()
            .expect("fecha local válida")
    }

    fn target(preset: &str, now: DateTime<Local>) -> (String, String) {
        defer_target(preset, now).expect("posposición válida")
    }

    #[test]
    fn posponer_una_hora_cruza_la_medianoche() {
        assert_eq!(
            target("hour", local(2026, 11, 26, 23, 30)),
            ("2026-11-27".to_string(), "00:30".to_string())
        );
    }

    #[test]
    fn esta_noche_es_hoy_salvo_que_ya_haya_pasado() {
        assert_eq!(
            target("tonight", local(2026, 11, 26, 18, 0)),
            ("2026-11-26".to_string(), "20:00".to_string())
        );
        assert_eq!(
            target("tonight", local(2026, 11, 26, 21, 0)),
            ("2026-11-27".to_string(), "20:00".to_string())
        );
    }

    #[test]
    fn manana_es_el_dia_siguiente_a_las_nueve() {
        assert_eq!(
            target("tomorrow", local(2026, 11, 26, 23, 0)),
            ("2026-11-27".to_string(), "09:00".to_string())
        );
    }

    #[test]
    fn fin_de_semana_es_el_proximo_sabado_o_domingo() {
        // Jueves 26 de noviembre de 2026 → sábado 28.
        assert_eq!(
            target("weekend", local(2026, 11, 26, 12, 0)),
            ("2026-11-28".to_string(), "10:00".to_string())
        );
        // Sábado por la mañana → el mismo sábado.
        assert_eq!(
            target("weekend", local(2026, 11, 28, 8, 0)),
            ("2026-11-28".to_string(), "10:00".to_string())
        );
        // Sábado por la tarde → domingo.
        assert_eq!(
            target("weekend", local(2026, 11, 28, 15, 0)),
            ("2026-11-29".to_string(), "10:00".to_string())
        );
        // Domingo → sábado siguiente.
        assert_eq!(
            target("weekend", local(2026, 11, 29, 12, 0)),
            ("2026-12-05".to_string(), "10:00".to_string())
        );
    }

    #[test]
    fn un_preset_desconocido_se_rechaza() {
        assert!(defer_target("later", local(2026, 11, 26, 12, 0)).is_err());
    }
}
