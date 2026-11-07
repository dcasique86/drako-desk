use chrono::{Duration, NaiveDate};
use rusqlite::params;
use tauri::State;

use crate::db;
use crate::error::AppError;
use crate::models::{Habit, HabitWithLogs};
use crate::state::AppState;

const VALID_COLOR: &str = "#ff7a45";

pub(crate) fn compute_streak(logs: &[String], today: NaiveDate) -> i64 {
    let mut cursor = today;
    if !logs
        .iter()
        .any(|day| day == &cursor.format("%Y-%m-%d").to_string())
    {
        cursor -= Duration::days(1);
        if !logs
            .iter()
            .any(|day| day == &cursor.format("%Y-%m-%d").to_string())
        {
            return 0;
        }
    }

    let mut streak = 0;
    loop {
        let key = cursor.format("%Y-%m-%d").to_string();
        if logs.iter().any(|day| day == &key) {
            streak += 1;
            cursor -= Duration::days(1);
        } else {
            break;
        }
    }
    streak
}

#[tauri::command]
pub fn habits_list(state: State<'_, AppState>) -> Result<Vec<HabitWithLogs>, AppError> {
    let conn = state.conn()?;
    let mut stmt = conn.prepare(
        "SELECT id, name, color, target_per_week, archived, created_at
         FROM habits WHERE archived = 0 ORDER BY created_at ASC",
    )?;

    let habits: Vec<Habit> = stmt
        .query_map([], |row| {
            Ok(Habit {
                id: row.get(0)?,
                name: row.get(1)?,
                color: row.get(2)?,
                target_per_week: row.get(3)?,
                archived: row.get::<_, i64>(4)? != 0,
                created_at: row.get(5)?,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;

    let today = db::today_local();
    let mut result = Vec::with_capacity(habits.len());

    let mut log_stmt =
        conn.prepare("SELECT day FROM habit_logs WHERE habit_id = ?1 ORDER BY day ASC")?;

    for habit in habits {
        let logs: Vec<String> = log_stmt
            .query_map(params![habit.id], |row| row.get::<_, String>(0))?
            .collect::<Result<Vec<_>, _>>()?;
        let streak = compute_streak(&logs, today);
        result.push(HabitWithLogs {
            habit,
            logs,
            streak,
        });
    }

    Ok(result)
}

#[tauri::command]
pub fn habits_create(
    state: State<'_, AppState>,
    name: String,
    color: String,
    target_per_week: i64,
) -> Result<Habit, AppError> {
    let name = name.trim();
    if name.is_empty() {
        return Err(AppError::invalid(
            "El nombre del hábito no puede estar vacío.",
        ));
    }
    if name.chars().count() > 120 {
        return Err(AppError::invalid(
            "El nombre es demasiado largo (máximo 120 caracteres).",
        ));
    }
    if !color.starts_with('#') || color.len() < 4 || color.len() > 9 {
        return Err(AppError::invalid("Color no válido."));
    }
    let target = target_per_week.clamp(1, 7);
    let id = db::new_id();
    let now = db::now_iso();

    let conn = state.conn()?;
    conn.execute(
        "INSERT INTO habits (id, name, color, target_per_week, archived, created_at)
         VALUES (?1, ?2, ?3, ?4, 0, ?5)",
        params![id, name, color, target, now],
    )?;

    Ok(Habit {
        id,
        name: name.to_string(),
        color: if color.is_empty() {
            VALID_COLOR.to_string()
        } else {
            color
        },
        target_per_week: target,
        archived: false,
        created_at: now,
    })
}

#[tauri::command]
pub fn habits_toggle_day(
    state: State<'_, AppState>,
    habit_id: String,
    day: String,
) -> Result<bool, AppError> {
    let parsed = NaiveDate::parse_from_str(&day, "%Y-%m-%d")
        .map_err(|_| AppError::invalid("Día no válido (AAAA-MM-DD)."))?;
    if parsed > db::today_local() {
        return Err(AppError::invalid("No se pueden marcar días futuros."));
    }

    let conn = state.conn()?;
    let exists: i64 = conn.query_row(
        "SELECT COUNT(*) FROM habit_logs WHERE habit_id = ?1 AND day = ?2",
        params![habit_id, day],
        |row| row.get(0),
    )?;

    if exists > 0 {
        conn.execute(
            "DELETE FROM habit_logs WHERE habit_id = ?1 AND day = ?2",
            params![habit_id, day],
        )?;
        Ok(false)
    } else {
        let habit_exists: i64 = conn.query_row(
            "SELECT COUNT(*) FROM habits WHERE id = ?1",
            params![habit_id],
            |row| row.get(0),
        )?;
        if habit_exists == 0 {
            return Err(AppError::not_found("el hábito"));
        }
        conn.execute(
            "INSERT INTO habit_logs (habit_id, day, created_at) VALUES (?1, ?2, ?3)",
            params![habit_id, day, db::now_iso()],
        )?;
        Ok(true)
    }
}

#[tauri::command]
pub fn habits_archive(
    state: State<'_, AppState>,
    id: String,
    archived: bool,
) -> Result<(), AppError> {
    let conn = state.conn()?;
    conn.execute(
        "UPDATE habits SET archived = ?2 WHERE id = ?1",
        params![id, if archived { 1 } else { 0 }],
    )?;
    Ok(())
}

#[tauri::command]
pub fn habits_delete(state: State<'_, AppState>, id: String) -> Result<(), AppError> {
    let conn = state.conn()?;
    conn.execute("DELETE FROM habits WHERE id = ?1", params![id])?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::NaiveDate;

    fn day(value: &str) -> NaiveDate {
        NaiveDate::parse_from_str(value, "%Y-%m-%d").expect("fecha válida")
    }

    fn logs(values: &[&str]) -> Vec<String> {
        values.iter().map(|value| value.to_string()).collect()
    }

    #[test]
    fn racha_vacia_es_cero() {
        assert_eq!(compute_streak(&[], day("2026-11-04")), 0);
    }

    #[test]
    fn racha_cuenta_dias_consecutivos_hasta_hoy() {
        let marcas = logs(&["2026-11-02", "2026-11-03", "2026-11-04"]);
        assert_eq!(compute_streak(&marcas, day("2026-11-04")), 3);
    }

    #[test]
    fn racha_sigue_viva_si_ayer_se_cumplio() {
        let marcas = logs(&["2026-11-02", "2026-11-03"]);
        assert_eq!(compute_streak(&marcas, day("2026-11-04")), 2);
    }

    #[test]
    fn racha_se_corta_con_hueco() {
        let marcas = logs(&["2026-11-01", "2026-11-03", "2026-11-04"]);
        assert_eq!(compute_streak(&marcas, day("2026-11-04")), 2);
    }

    #[test]
    fn racha_antigua_ya_no_cuenta() {
        let marcas = logs(&["2026-10-01", "2026-10-02"]);
        assert_eq!(compute_streak(&marcas, day("2026-11-04")), 0);
    }
}
