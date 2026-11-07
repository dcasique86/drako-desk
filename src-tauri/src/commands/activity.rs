use chrono::{Duration, Local, NaiveDate};
use rusqlite::{params, Connection};
use tauri::State;

use crate::commands::habits::compute_streak;
use crate::db;
use crate::error::AppError;
use crate::models::{
    ActivityDay, ActivityFocus, ActivityHabit, ActivityReport, ActivityTasks, DayValue,
};
use crate::state::AppState;

fn local_day(iso: &str) -> Option<NaiveDate> {
    chrono::DateTime::parse_from_rfc3339(iso)
        .ok()
        .map(|value| value.with_timezone(&Local).date_naive())
}

fn index_of(day: NaiveDate, from: NaiveDate, days: i64) -> Option<usize> {
    let diff = (day - from).num_days();
    if diff >= 0 && diff < days {
        Some(diff as usize)
    } else {
        None
    }
}

fn build_report(
    conn: &Connection,
    from: NaiveDate,
    to: NaiveDate,
    days: i64,
) -> Result<ActivityReport, AppError> {
    let today = to.format("%Y-%m-%d").to_string();

    let mut daily: Vec<ActivityDay> = (0..days)
        .map(|offset| ActivityDay {
            day: (from + Duration::days(offset)).format("%Y-%m-%d").to_string(),
            tasks_completed: 0,
            focus_seconds: 0,
            habits_completed: 0,
        })
        .collect();

    let mut tasks = ActivityTasks::default();
    {
        let mut stmt =
            conn.prepare("SELECT created_at, completed_at, status, due_date FROM tasks")?;
        let mut rows = stmt.query([])?;
        while let Some(row) = rows.next()? {
            let created_at: String = row.get(0)?;
            let completed_at: Option<String> = row.get(1)?;
            let status: String = row.get(2)?;
            let due_date: Option<String> = row.get(3)?;

            if let Some(day) = local_day(&created_at) {
                if index_of(day, from, days).is_some() {
                    tasks.created += 1;
                }
            }
            if let Some(completed_at) = completed_at {
                if let Some(day) = local_day(&completed_at) {
                    if let Some(index) = index_of(day, from, days) {
                        tasks.completed += 1;
                        daily[index].tasks_completed += 1;
                    }
                }
            }
            if status == "pending" {
                tasks.pending += 1;
                if let Some(due) = due_date {
                    if !due.is_empty() && due < today {
                        tasks.overdue += 1;
                    }
                }
            }
        }
    }

    let mut habits = Vec::new();
    {
        let mut stmt = conn.prepare(
            "SELECT id, name, color, target_per_week
             FROM habits WHERE archived = 0 ORDER BY created_at ASC",
        )?;
        let habit_rows = stmt
            .query_map([], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, i64>(3)?,
                ))
            })?
            .collect::<Result<Vec<_>, _>>()?;

        let mut log_stmt =
            conn.prepare("SELECT day FROM habit_logs WHERE habit_id = ?1 ORDER BY day ASC")?;

        for (id, name, color, target_per_week) in habit_rows {
            let logs: Vec<String> = log_stmt
                .query_map(params![id], |row| row.get::<_, String>(0))?
                .collect::<Result<Vec<_>, _>>()?;

            let mut completed = 0i64;
            for log in &logs {
                if let Ok(day) = NaiveDate::parse_from_str(log, "%Y-%m-%d") {
                    if let Some(index) = index_of(day, from, days) {
                        completed += 1;
                        daily[index].habits_completed += 1;
                    }
                }
            }

            let rate = if days > 0 {
                ((completed as f64 / days as f64) * 1000.0).round() / 10.0
            } else {
                0.0
            };

            habits.push(ActivityHabit {
                id,
                name,
                color,
                target_per_week,
                days_completed: completed,
                days_in_range: days,
                rate,
                streak: compute_streak(&logs, to),
            });
        }
    }

    let mut focus = ActivityFocus::default();
    {
        let mut stmt =
            conn.prepare("SELECT started_at, duration_seconds, completed FROM focus_sessions")?;
        let mut rows = stmt.query([])?;
        while let Some(row) = rows.next()? {
            let started_at: String = row.get(0)?;
            let duration: i64 = row.get(1)?;
            let completed: bool = row.get::<_, i64>(2)? != 0;

            if let Some(day) = local_day(&started_at) {
                if let Some(index) = index_of(day, from, days) {
                    focus.total_seconds += duration;
                    focus.sessions += 1;
                    if completed {
                        focus.completed_sessions += 1;
                    }
                    daily[index].focus_seconds += duration;
                }
            }
        }
    }
    focus.by_day = daily
        .iter()
        .map(|day| DayValue {
            day: day.day.clone(),
            value: day.focus_seconds,
        })
        .collect();

    Ok(ActivityReport {
        from: from.format("%Y-%m-%d").to_string(),
        to: today,
        days,
        tasks,
        habits,
        focus,
        daily,
    })
}

#[tauri::command]
pub fn activity_report(
    state: State<'_, AppState>,
    days: Option<i64>,
) -> Result<ActivityReport, AppError> {
    let days = days.unwrap_or(7).clamp(7, 90);
    let to = db::today_local();
    let from = to - Duration::days(days - 1);

    let conn = state.conn()?;
    build_report(&conn, from, to, days)
}
