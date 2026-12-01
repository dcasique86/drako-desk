use chrono::{DateTime, Duration, Local, SecondsFormat, Utc};
use rusqlite::{params, Connection, OptionalExtension};
use tauri::{AppHandle, Manager, State};
use tauri_plugin_notification::NotificationExt;

use crate::commands::tasks;
use crate::db;
use crate::error::AppError;
use crate::island::{self, IslandAction, IslandNotice};
use crate::models::Task;
use crate::state::AppState;

/// Cada cuánto se comprueba si toca avisar. Veinte segundos dan margen para
/// no encadenar dos avisos en el mismo instante sin gastar batería.
const TICK_SECS: u64 = 20;

/// Un recordatorio más viejo que esto ya no aporta nada: al abrir la app
/// después de medio día no queremos una avalancha de avisos atrasados.
const MAX_AGE_HOURS: i64 = 6;

/// Posponer por defecto y límites del botón de la isla.
const DEFAULT_SNOOZE_MINUTES: i64 = 10;
const MAX_SNOOZE_MINUTES: i64 = 240;

#[derive(Debug, Clone)]
pub struct DueReminder {
    pub id: String,
    pub title: String,
    pub due_time: String,
}

fn utc_stamp(now: DateTime<Utc>) -> String {
    now.to_rfc3339_opts(SecondsFormat::Millis, true)
}

/// Recorta el título para que quepa en la tarjeta de 560 px.
fn short(text: &str, max: usize) -> String {
    if text.chars().count() <= max {
        return text.to_string();
    }
    let mut value: String = text.chars().take(max.saturating_sub(1)).collect();
    value.push('…');
    value
}

/// Devuelve el recordatorio que toca ahora, si hay alguno, y lo marca como
/// avisado. Solo uno por llamada: la isla muestra una tarjeta cada vez.
///
/// Una tarea es un recordatorio cuando tiene fecha y hora. `reminded_at`
/// evita repetirlo; `snoozed_until` permite posponer sin cambiar la hora
/// original de la tarea.
pub(crate) fn take_due(
    conn: &Connection,
    now: DateTime<Local>,
) -> Result<Option<DueReminder>, AppError> {
    let enabled = db::get_setting(conn, "reminders.enabled")?
        .map(|value| value != "0")
        .unwrap_or(true);
    if !enabled {
        return Ok(None);
    }

    let local = now.naive_local();
    let now_key = local.format("%Y-%m-%dT%H:%M").to_string();
    let floor_key = (local - Duration::hours(MAX_AGE_HOURS))
        .format("%Y-%m-%dT%H:%M")
        .to_string();
    let utc_now = utc_stamp(now.with_timezone(&Utc));

    // Los que quedaron demasiado atrás se marcan como vistos sin mostrarse.
    conn.execute(
        "UPDATE tasks SET reminded_at = ?1
         WHERE status = 'pending'
           AND due_date IS NOT NULL AND due_time IS NOT NULL
           AND (due_date || 'T' || due_time) < ?2
           AND (reminded_at IS NULL
                OR (snoozed_until IS NOT NULL AND snoozed_until > reminded_at))",
        params![utc_now, floor_key],
    )?;

    let due = conn
        .query_row(
            "SELECT id, title, due_time FROM tasks
             WHERE status = 'pending'
               AND due_date IS NOT NULL AND due_time IS NOT NULL
               AND (due_date || 'T' || due_time) <= ?1
               AND (due_date || 'T' || due_time) >= ?2
               AND (reminded_at IS NULL
                    OR (snoozed_until IS NOT NULL AND snoozed_until > reminded_at))
               AND (snoozed_until IS NULL OR snoozed_until <= ?3)
             ORDER BY due_date ASC, due_time ASC
             LIMIT 1",
            params![now_key, floor_key, utc_now],
            |row| {
                Ok(DueReminder {
                    id: row.get(0)?,
                    title: row.get(1)?,
                    due_time: row.get(2)?,
                })
            },
        )
        .optional()?;

    if let Some(ref reminder) = due {
        conn.execute(
            "UPDATE tasks SET reminded_at = ?2 WHERE id = ?1",
            params![reminder.id, utc_stamp(now.with_timezone(&Utc))],
        )?;
    }

    Ok(due)
}

pub(crate) fn reminder_notice(reminder: &DueReminder) -> IslandNotice {
    IslandNotice {
        id: db::new_id(),
        kind: "reminder".to_string(),
        title: "Es la hora".to_string(),
        body: format!("«{}» · {}", short(&reminder.title, 80), reminder.due_time),
        mood: "curious".to_string(),
        primary_label: "Hecho".to_string(),
        metrics: Vec::new(),
        action: Some(IslandAction {
            label: "Ver tarea".to_string(),
            view: "tasks".to_string(),
        }),
        task_id: Some(reminder.id.clone()),
        snooze_minutes: Some(DEFAULT_SNOOZE_MINUTES),
    }
}

/// Hilo de fondo: comprueba los recordatorios aunque la ventana principal
/// esté oculta. Con la isla apagada se usa una notificación de Windows para
/// no perder el aviso.
pub fn start(app: AppHandle) {
    std::thread::spawn(move || loop {
        std::thread::sleep(std::time::Duration::from_secs(TICK_SECS));

        let state = app.state::<AppState>();
        let Ok(conn) = state.conn() else {
            continue;
        };
        let due = take_due(&conn, Local::now());
        drop(conn);

        let Ok(Some(reminder)) = due else {
            continue;
        };
        log::info!("Recordatorio entregado (tarea {})", reminder.id);
        let notice = reminder_notice(&reminder);

        if island::island_enabled() {
            island::emit_notice(&app, &notice);
        } else {
            let _ = app
                .notification()
                .builder()
                .title(notice.title.clone())
                .body(notice.body.clone())
                .show();
        }
    });
}

/// Posponer un recordatorio sin tocar la hora de la tarea. El aviso vuelve
/// a aparecer cuando vence el plazo; el máximo evita posponerlo un día sin
/// darse cuenta.
#[tauri::command]
pub fn tasks_snooze(
    state: State<'_, AppState>,
    id: String,
    minutes: Option<i64>,
) -> Result<Task, AppError> {
    let conn = state.conn()?;
    let task = tasks::fetch(&conn, &id)?;

    if task.status == "done" {
        return Err(AppError::invalid("La tarea ya está completada."));
    }
    if task.due_date.is_none() || task.due_time.is_none() {
        return Err(AppError::invalid("La tarea no tiene recordatorio."));
    }

    let minutes = minutes
        .unwrap_or(DEFAULT_SNOOZE_MINUTES)
        .clamp(1, MAX_SNOOZE_MINUTES);
    let until = utc_stamp(Utc::now() + Duration::minutes(minutes));

    conn.execute(
        "UPDATE tasks SET snoozed_until = ?2, updated_at = ?3 WHERE id = ?1",
        params![id, until, db::now_iso()],
    )?;

    tasks::fetch(&conn, &id)
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::{NaiveDate, TimeZone};
    use rusqlite::Connection;

    fn test_conn() -> Connection {
        let conn = Connection::open_in_memory().expect("sqlite en memoria");
        conn.execute_batch(
            "CREATE TABLE settings (
                key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL
             );
             CREATE TABLE tasks (
                id TEXT PRIMARY KEY, title TEXT NOT NULL,
                status TEXT NOT NULL DEFAULT 'pending',
                priority INTEGER NOT NULL DEFAULT 1,
                due_date TEXT, due_time TEXT,
                source TEXT NOT NULL DEFAULT 'manual',
                created_at TEXT NOT NULL DEFAULT '',
                updated_at TEXT NOT NULL DEFAULT '',
                completed_at TEXT,
                reminded_at TEXT, snoozed_until TEXT
             );",
        )
        .expect("esquema de prueba");
        conn
    }

    fn at(hour: u32, minute: u32) -> DateTime<Local> {
        Local
            .with_ymd_and_hms(2026, 11, 12, hour, minute, 0)
            .single()
            .expect("hora local válida")
    }

    fn insert_task(conn: &Connection, id: &str, title: &str, day: &str, time: &str) {
        conn.execute(
            "INSERT INTO tasks (id, title, status, due_date, due_time)
             VALUES (?1, ?2, 'pending', ?3, ?4)",
            params![id, title, day, time],
        )
        .expect("tarea de prueba");
    }

    #[test]
    fn avisa_una_sola_vez_cuando_llega_la_hora() {
        let conn = test_conn();
        insert_task(&conn, "t1", "Informe", "2026-11-12", "09:30");

        let due = take_due(&conn, at(9, 31)).expect("consulta").expect("aviso");
        assert_eq!(due.id, "t1");
        assert_eq!(due.title, "Informe");
        assert_eq!(due.due_time, "09:30");

        // Ya se marcó: no se repite en el siguiente ciclo.
        assert!(take_due(&conn, at(9, 32)).expect("consulta").is_none());
    }

    #[test]
    fn no_avisa_antes_de_la_hora_ni_de_tareas_completadas() {
        let conn = test_conn();
        insert_task(&conn, "t1", "Informe", "2026-11-12", "09:30");
        assert!(take_due(&conn, at(9, 29)).expect("consulta").is_none());

        conn.execute("UPDATE tasks SET status = 'done' WHERE id = 't1'", [])
            .expect("completar");
        assert!(take_due(&conn, at(9, 31)).expect("consulta").is_none());
    }

    #[test]
    fn posponer_reaparece_al_vencer_el_plazo_y_luego_para() {
        let conn = test_conn();
        insert_task(&conn, "t1", "Informe", "2026-11-12", "09:30");

        assert!(take_due(&conn, at(9, 31)).expect("consulta").is_some());

        // Posponer 10 minutos desde las 09:31.
        let until = utc_stamp(at(9, 41).with_timezone(&Utc));
        conn.execute(
            "UPDATE tasks SET snoozed_until = ?2 WHERE id = 't1'",
            params!["t1", until],
        )
        .expect("posponer");

        assert!(take_due(&conn, at(9, 35)).expect("consulta").is_none());
        assert!(take_due(&conn, at(9, 41)).expect("consulta").is_some());
        assert!(take_due(&conn, at(9, 42)).expect("consulta").is_none());
    }

    #[test]
    fn los_avisos_muy_atrasados_se_descartan_sin_mostrarse() {
        let conn = test_conn();
        insert_task(&conn, "t1", "Ayer", "2026-11-11", "09:30");

        assert!(take_due(&conn, at(20, 0)).expect("consulta").is_none());

        let reminded: Option<String> = conn
            .query_row("SELECT reminded_at FROM tasks WHERE id = 't1'", [], |row| {
                row.get(0)
            })
            .expect("estado");
        assert!(reminded.is_some(), "debe quedar marcado como visto");
    }

    #[test]
    fn desactivado_no_consume_recordatorios() {
        let conn = test_conn();
        db::set_setting(&conn, "reminders.enabled", "0").expect("ajuste");
        insert_task(&conn, "t1", "Informe", "2026-11-12", "09:30");

        assert!(take_due(&conn, at(9, 31)).expect("consulta").is_none());

        let reminded: Option<String> = conn
            .query_row("SELECT reminded_at FROM tasks WHERE id = 't1'", [], |row| {
                row.get(0)
            })
            .expect("estado");
        assert!(reminded.is_none(), "no debe marcarse si está desactivado");
    }

    #[test]
    fn el_aviso_de_recordatorio_es_accionable() {
        let reminder = DueReminder {
            id: "t1".to_string(),
            title: "Informe".to_string(),
            due_time: "09:30".to_string(),
        };
        let notice = reminder_notice(&reminder);

        assert_eq!(notice.kind, "reminder");
        assert_eq!(notice.primary_label, "Hecho");
        assert_eq!(notice.task_id.as_deref(), Some("t1"));
        assert_eq!(notice.snooze_minutes, Some(10));
        assert!(notice.body.contains("Informe"));
        assert!(notice.body.contains("09:30"));
        assert_eq!(
            notice.action.as_ref().map(|action| action.view.as_str()),
            Some("tasks")
        );
    }

    #[test]
    fn el_titulo_largo_se_recorta_sin_partir_caracteres() {
        let reminder = DueReminder {
            id: "t1".to_string(),
            title: "á".repeat(120),
            due_time: "09:30".to_string(),
        };
        let notice = reminder_notice(&reminder);
        assert!(notice.body.chars().count() < 120);
        assert!(notice.body.contains('…'));
    }

    #[test]
    fn la_fecha_de_una_tarea_se_compara_como_texto_iso() {
        // La consulta usa `due_date || 'T' || due_time`; comprobar que el
        // orden lexicográfico coincide con el orden temporal en el mismo día.
        let day = NaiveDate::parse_from_str("2026-11-12", "%Y-%m-%d").expect("fecha");
        assert_eq!(day.format("%Y-%m-%d").to_string(), "2026-11-12");
        assert!("2026-11-12T09:05" < "2026-11-12T10:00");
    }
}
