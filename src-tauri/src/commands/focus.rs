use chrono::{Datelike, Duration, Local, NaiveDate};
use rusqlite::params;
use tauri::State;

use crate::db;
use crate::error::AppError;
use crate::models::{FocusSession, FocusSessionInput, FocusStats};
use crate::state::AppState;

#[tauri::command]
pub fn focus_sessions_list(
    state: State<'_, AppState>,
    limit: Option<i64>,
) -> Result<Vec<FocusSession>, AppError> {
    let limit = limit.unwrap_or(20).clamp(1, 200);
    let conn = state.conn()?;
    let mut stmt = conn.prepare(
        "SELECT id, label, duration_seconds, completed, started_at, ended_at
         FROM focus_sessions ORDER BY started_at DESC LIMIT ?1",
    )?;

    let rows = stmt.query_map(params![limit], |row| {
        Ok(FocusSession {
            id: row.get(0)?,
            label: row.get(1)?,
            duration_seconds: row.get(2)?,
            completed: row.get::<_, i64>(3)? != 0,
            started_at: row.get(4)?,
            ended_at: row.get(5)?,
        })
    })?;

    let mut sessions = Vec::new();
    for row in rows {
        sessions.push(row?);
    }
    Ok(sessions)
}

#[tauri::command]
pub fn focus_session_save(
    state: State<'_, AppState>,
    input: FocusSessionInput,
) -> Result<FocusSession, AppError> {
    if input.duration_seconds <= 0 || input.duration_seconds > 12 * 3600 {
        return Err(AppError::invalid("Duración de sesión fuera de rango."));
    }
    let label = input.label.trim();
    let label = if label.is_empty() {
        "Sesión de enfoque".to_string()
    } else {
        label.chars().take(120).collect()
    };

    let id = db::new_id();
    let conn = state.conn()?;
    conn.execute(
        "INSERT INTO focus_sessions (id, label, duration_seconds, completed, started_at, ended_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        params![
            id,
            label,
            input.duration_seconds,
            if input.completed { 1 } else { 0 },
            input.started_at,
            input.ended_at
        ],
    )?;

    Ok(FocusSession {
        id,
        label,
        duration_seconds: input.duration_seconds,
        completed: input.completed,
        started_at: input.started_at,
        ended_at: input.ended_at,
    })
}

fn local_day(iso: &str) -> Option<NaiveDate> {
    chrono::DateTime::parse_from_rfc3339(iso)
        .ok()
        .map(|value| value.with_timezone(&Local).date_naive())
}

#[tauri::command]
pub fn focus_stats(state: State<'_, AppState>) -> Result<FocusStats, AppError> {
    let conn = state.conn()?;
    let mut stmt =
        conn.prepare("SELECT started_at, duration_seconds, completed FROM focus_sessions")?;
    let rows = stmt.query_map([], |row| {
        Ok((
            row.get::<_, String>(0)?,
            row.get::<_, i64>(1)?,
            row.get::<_, i64>(2)? != 0,
        ))
    })?;

    let today = Local::now().date_naive();
    let monday = today - Duration::days(today.weekday().num_days_from_monday() as i64);

    let mut stats = FocusStats {
        today_seconds: 0,
        week_seconds: 0,
        total_sessions: 0,
        completed_sessions: 0,
    };

    for row in rows {
        let (started_at, duration, completed) = row?;
        stats.total_sessions += 1;
        if completed {
            stats.completed_sessions += 1;
        }
        if let Some(day) = local_day(&started_at) {
            if day == today {
                stats.today_seconds += duration;
            }
            if day >= monday && day <= today {
                stats.week_seconds += duration;
            }
        }
    }

    Ok(stats)
}
