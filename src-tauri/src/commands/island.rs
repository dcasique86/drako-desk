use chrono::{Local, NaiveDate, Timelike};
use rusqlite::{params, Connection, OptionalExtension};
use tauri::{AppHandle, Emitter, Manager, State};

use crate::db;
use crate::error::AppError;
use crate::island::{self, IslandAction, IslandNotice};
use crate::models::{DailyDigest, DigestFocus, DigestHabits, DigestMetric, DigestTasks};
use crate::state::AppState;

const ALLOWED_VIEWS: [&str; 8] = [
    "chat", "tasks", "habits", "focus", "activity", "mail", "pc", "settings",
];

fn island_window(app: &AppHandle) -> Result<tauri::WebviewWindow, AppError> {
    app.get_webview_window(island::LABEL)
        .ok_or_else(|| AppError::new("ISLAND_MISSING", "La isla no está disponible."))
}

fn show_main(app: &AppHandle) -> Result<(), AppError> {
    let main = app
        .get_webview_window(island::MAIN_LABEL)
        .ok_or_else(|| AppError::new("MAIN_MISSING", "La ventana principal no está disponible."))?;

    if !main.is_visible().unwrap_or(true) {
        main.show().map_err(|err| {
            AppError::new("MAIN_SHOW", format!("No se pudo mostrar Drako Desk: {err}"))
        })?;
    }

    let _ = main.unminimize();
    main.set_focus().map_err(|err| {
        AppError::new(
            "MAIN_FOCUS",
            format!("No se pudo enfocar Drako Desk: {err}"),
        )
    })
}

/// Muestra la isla sin cambiar su geometría ni darle el foco.
#[tauri::command]
pub fn island_show(app: AppHandle) -> Result<(), AppError> {
    // Apagada desde Ajustes: ningún aviso ni comando la vuelve a mostrar.
    if !island::island_enabled() {
        return Ok(());
    }
    let window = island_window(&app)?;
    window
        .show()
        .map_err(|err| AppError::new("ISLAND_SHOW", format!("No se pudo mostrar la isla: {err}")))?;
    crate::tray::refresh(&app);
    Ok(())
}

#[tauri::command]
pub fn island_hide(app: AppHandle) -> Result<(), AppError> {
    let window = island_window(&app)?;
    window
        .hide()
        .map_err(|err| AppError::new("ISLAND_HIDE", format!("No se pudo ocultar la isla: {err}")))?;
    crate::tray::refresh(&app);
    Ok(())
}

/// Cambia entre compacta, aviso y expandida: redimensiona, recentra y
/// vuelve a recortar la ventana.
#[tauri::command]
pub fn island_set_mode(app: AppHandle, mode: String) -> Result<(), AppError> {
    let parsed =
        island::Mode::parse(&mode).ok_or_else(|| AppError::invalid("Modo de isla no válido."))?;
    let window = island_window(&app)?;
    island::place(&app, &window, parsed).map_err(|err| {
        AppError::new(
            "ISLAND_GEOMETRY",
            format!("No se pudo ajustar la isla: {err}"),
        )
    })
}

/// Arrastre de la burbuja: el frontend envía deltas en píxeles lógicos y
/// Rust los convierte a físicos con el factor de escala de la ventana.
#[tauri::command]
pub fn island_drag_by(app: AppHandle, dx: f64, dy: f64) -> Result<(), AppError> {
    if !dx.is_finite() || !dy.is_finite() {
        return Err(AppError::invalid("Desplazamiento de isla no válido."));
    }
    // Un delta absurdo solo puede venir de un error de cálculo: se acota para
    // que la ventana no salte a coordenadas imposibles.
    let dx = dx.clamp(-2000.0, 2000.0);
    let dy = dy.clamp(-2000.0, 2000.0);
    let window = island_window(&app)?;
    island::drag_by(&window, dx, dy)
        .map_err(|err| AppError::new("ISLAND_MOVE", format!("No se pudo mover la isla: {err}")))
}

/// Fin del arrastre: deja la burbuja dentro de una pantalla visible y guarda
/// la posición para el próximo arranque.
#[tauri::command]
pub fn island_drag_end(app: AppHandle, state: State<'_, AppState>) -> Result<(), AppError> {
    let window = island_window(&app)?;
    let (x, y) = island::end_drag(&app, &window)
        .map_err(|err| AppError::new("ISLAND_MOVE", format!("No se pudo mover la isla: {err}")))?;
    let conn = state.conn()?;
    db::set_setting(&conn, "island.position.x", &x.to_string())?;
    db::set_setting(&conn, "island.position.y", &y.to_string())?;
    Ok(())
}

/// Devuelve el resumen diario si toca mostrarlo y lo marca como entregado.
/// Es la única puerta de entrada: así el arranque y el comprobador periódico
/// no pueden duplicarlo.
fn take_digest_if_due(
    conn: &Connection,
    now: chrono::DateTime<Local>,
) -> Result<Option<IslandNotice>, AppError> {
    if now.hour() < 8 {
        return Ok(None);
    }

    let enabled = db::get_setting(conn, "island.digest.enabled")?
        .map(|value| value != "0")
        .unwrap_or(true);
    if !enabled {
        return Ok(None);
    }

    let day = now.date_naive();
    let today = day.format("%Y-%m-%d").to_string();
    let last = db::get_setting(conn, "island.digest.day")?;
    if last.as_deref() == Some(today.as_str()) {
        return Ok(None);
    }

    let digest = daily_digest(conn, day)?;
    db::set_setting(conn, "island.digest.day", &today)?;
    Ok(Some(digest_notice(digest)))
}

/// Comprueba cada minuto si ha llegado la hora del resumen. Cubre el caso de
/// una app que se abrió antes de las 08:00 y sigue funcionando: sin esto, el
/// resumen solo aparecería al arrancar o al encadenar otro aviso.
pub fn start_daily_digest(app: AppHandle) {
    std::thread::spawn(move || loop {
        std::thread::sleep(std::time::Duration::from_secs(60));
        if !island::island_enabled() {
            continue;
        }

        let state = app.state::<AppState>();
        let Ok(conn) = state.conn() else {
            continue;
        };
        if let Ok(Some(notice)) = take_digest_if_due(&conn, Local::now()) {
            drop(conn);
            log::info!("Resumen diario entregado");
            island::emit_notice(&app, &notice);
        }
    });
}

/// Siguiente aviso pendiente, en orden de prioridad: bienvenida de la
/// sesión de Windows, resumen diario desde las 08:00, tareas que vencen y
/// hábitos sin marcar. Cada aviso se marca al entregarse para no repetirse.
#[tauri::command]
pub fn island_next_notice(state: State<'_, AppState>) -> Result<Option<IslandNotice>, AppError> {
    if !island::island_enabled() {
        return Ok(None);
    }

    let conn = state.conn()?;

    let boot = island::boot_reference_iso();
    let stored = db::get_setting(&conn, "island.welcome.systemStart")?;
    if !island::same_boot_session(stored.as_deref(), &boot) {
        db::set_setting(&conn, "island.welcome.systemStart", &boot)?;
        return Ok(Some(welcome_notice()));
    }

    let today = db::today_local().format("%Y-%m-%d").to_string();

    if let Some(notice) = take_digest_if_due(&conn, Local::now())? {
        return Ok(Some(notice));
    }

    let last_task = db::get_setting(&conn, "island.reminder.taskDay")?;
    if last_task.as_deref() != Some(today.as_str()) {
        if let Some(notice) = task_notice(&conn, &today)? {
            db::set_setting(&conn, "island.reminder.taskDay", &today)?;
            return Ok(Some(notice));
        }
    }

    let last_habit = db::get_setting(&conn, "island.reminder.habitDay")?;
    if Local::now().hour() >= 20 && last_habit.as_deref() != Some(today.as_str()) {
        if let Some(notice) = habit_notice(&conn, &today)? {
            db::set_setting(&conn, "island.reminder.habitDay", &today)?;
            return Ok(Some(notice));
        }
    }

    Ok(None)
}

/// La bienvenida cambia de saludo según la hora local y solo se muestra
/// una vez por sesión de Windows.
fn welcome_notice() -> IslandNotice {
    let (greeting, body, mood) = match Local::now().hour() {
        5..=11 => (
            "Buenos días",
            "Un día nuevo por delante. ¿Empezamos?",
            "happy",
        ),
        12..=18 => (
            "Buenas tardes",
            "¿Seguimos con lo que tenías pendiente?",
            "neutral",
        ),
        _ => (
            "Buenas noches",
            "Ya es tarde. Dejemos algo listo para mañana.",
            "sleepy",
        ),
    };

    IslandNotice {
        id: db::new_id(),
        kind: "welcome".to_string(),
        title: format!("{greeting}, soy Drako."),
        body: body.to_string(),
        mood: mood.to_string(),
        primary_label: "Abrir Drako".to_string(),
        metrics: Vec::new(),
        action: None,
        task_id: None,
        snooze_minutes: None,
    }
}

fn local_day(iso: &str) -> Option<NaiveDate> {
    chrono::DateTime::parse_from_rfc3339(iso)
        .ok()
        .map(|value| value.with_timezone(&Local).date_naive())
}

fn metric(key: &str, label: &str, value: String) -> DigestMetric {
    DigestMetric {
        key: key.to_string(),
        label: label.to_string(),
        value,
    }
}

/// Resumen honesto de la jornada. Sin datos devuelve `has_data = false` y
/// ninguna métrica: la isla no inventa números para rellenar la tarjeta.
fn daily_digest(conn: &Connection, today: NaiveDate) -> Result<DailyDigest, AppError> {
    let today_key = today.format("%Y-%m-%d").to_string();

    let pending: i64 = conn.query_row(
        "SELECT COUNT(*) FROM tasks WHERE status = 'pending'",
        [],
        |row| row.get(0),
    )?;
    let due_today: i64 = conn.query_row(
        "SELECT COUNT(*) FROM tasks
         WHERE status = 'pending' AND due_date IS NOT NULL AND substr(due_date, 1, 10) = ?1",
        params![today_key],
        |row| row.get(0),
    )?;
    let overdue: i64 = conn.query_row(
        "SELECT COUNT(*) FROM tasks
         WHERE status = 'pending' AND due_date IS NOT NULL AND due_date <> ''
           AND substr(due_date, 1, 10) < ?1",
        params![today_key],
        |row| row.get(0),
    )?;

    let mut completed_today = 0i64;
    {
        let mut stmt =
            conn.prepare("SELECT completed_at FROM tasks WHERE completed_at IS NOT NULL")?;
        let rows = stmt.query_map([], |row| row.get::<_, String>(0))?;
        for row in rows {
            if local_day(&row?) == Some(today) {
                completed_today += 1;
            }
        }
    }

    let active_habits: i64 = conn.query_row(
        "SELECT COUNT(*) FROM habits WHERE archived = 0",
        [],
        |row| row.get(0),
    )?;
    let completed_habits: i64 = conn.query_row(
        "SELECT COUNT(*) FROM habit_logs l
         JOIN habits h ON h.id = l.habit_id
         WHERE h.archived = 0 AND l.day = ?1",
        params![today_key],
        |row| row.get(0),
    )?;

    let mut focus_seconds = 0i64;
    let mut focus_sessions = 0i64;
    {
        let mut stmt = conn.prepare("SELECT started_at, duration_seconds FROM focus_sessions")?;
        let rows = stmt.query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?))
        })?;
        for row in rows {
            let (started_at, duration) = row?;
            if local_day(&started_at) == Some(today) {
                focus_sessions += 1;
                focus_seconds += duration;
            }
        }
    }

    let has_data = pending > 0
        || due_today > 0
        || overdue > 0
        || completed_today > 0
        || active_habits > 0
        || focus_sessions > 0;

    let mut metrics = Vec::new();
    if has_data {
        if pending > 0 {
            metrics.push(metric("tasks.pending", "Pendientes", pending.to_string()));
        }
        if due_today > 0 {
            metrics.push(metric("tasks.today", "Para hoy", due_today.to_string()));
        }
        if overdue > 0 {
            metrics.push(metric("tasks.overdue", "Vencidas", overdue.to_string()));
        }
        if completed_today > 0 {
            metrics.push(metric(
                "tasks.completed",
                "Completadas",
                completed_today.to_string(),
            ));
        }
        if active_habits > 0 {
            metrics.push(metric(
                "habits.today",
                "Hábitos",
                format!("{completed_habits}/{active_habits}"),
            ));
        }
        if focus_seconds > 0 {
            metrics.push(metric(
                "focus.today",
                "Enfoque",
                format!("{} min", (focus_seconds + 59) / 60),
            ));
        }
        // La tarjeta de la isla mide 560 × 170: con más de tres métricas el
        // contenido se recorta. El resto del detalle sigue en el texto.
        metrics.truncate(3);
    }

    let mut parts: Vec<String> = Vec::new();
    if pending > 0 {
        parts.push(if pending == 1 {
            "Tienes 1 tarea pendiente".to_string()
        } else {
            format!("Tienes {pending} tareas pendientes")
        });
    }
    if due_today > 0 {
        parts.push(if due_today == 1 {
            "1 vence hoy".to_string()
        } else {
            format!("{due_today} vencen hoy")
        });
    }
    if overdue > 0 {
        parts.push(if overdue == 1 {
            "1 está vencida".to_string()
        } else {
            format!("{overdue} están vencidas")
        });
    }
    if completed_today > 0 {
        parts.push(if completed_today == 1 {
            "Ya completaste 1 tarea hoy".to_string()
        } else {
            format!("Ya completaste {completed_today} tareas hoy")
        });
    }
    if active_habits > 0 {
        parts.push(format!(
            "{completed_habits} de {active_habits} hábitos marcados"
        ));
    }
    if focus_seconds > 0 {
        parts.push(format!("{} min de enfoque", (focus_seconds + 59) / 60));
    }

    let body = if parts.is_empty() {
        "Todavía no hay nada registrado hoy. Cuando quieras, empezamos por algo pequeño."
            .to_string()
    } else {
        format!("{}.", parts.join(". "))
    };

    Ok(DailyDigest {
        day: today_key,
        headline: if has_data {
            "Tu jornada de hoy".to_string()
        } else {
            "Un día por delante".to_string()
        },
        body,
        metrics,
        tasks: DigestTasks {
            pending,
            due_today,
            overdue,
            completed_today,
        },
        habits: DigestHabits {
            active: active_habits,
            completed_today: completed_habits,
        },
        focus: DigestFocus {
            seconds_today: focus_seconds,
            sessions_today: focus_sessions,
        },
        has_data,
    })
}

fn digest_notice(digest: DailyDigest) -> IslandNotice {
    let label = "Ver actividad".to_string();
    IslandNotice {
        id: db::new_id(),
        kind: "digest".to_string(),
        title: digest.headline,
        body: digest.body,
        mood: if digest.has_data {
            "curious".to_string()
        } else {
            "happy".to_string()
        },
        primary_label: label.clone(),
        metrics: digest.metrics,
        action: Some(IslandAction {
            label,
            view: "activity".to_string(),
        }),
        task_id: None,
        snooze_minutes: None,
    }
}

fn task_notice(conn: &Connection, today: &str) -> Result<Option<IslandNotice>, AppError> {
    let (count, overdue): (i64, i64) = conn.query_row(
        "SELECT COUNT(*),
                COALESCE(SUM(CASE WHEN substr(due_date, 1, 10) < ?1 THEN 1 ELSE 0 END), 0)
         FROM tasks
         WHERE status = 'pending'
           AND due_date IS NOT NULL
           AND due_date <> ''
           AND substr(due_date, 1, 10) <= ?1",
        params![today],
        |row| Ok((row.get(0)?, row.get(1)?)),
    )?;

    if count == 0 {
        return Ok(None);
    }

    let body = if count == 1 {
        let title: Option<String> = conn
            .query_row(
                "SELECT title FROM tasks
                 WHERE status = 'pending'
                   AND due_date IS NOT NULL
                   AND due_date <> ''
                   AND substr(due_date, 1, 10) <= ?1
                 ORDER BY due_date ASC LIMIT 1",
                params![today],
                |row| row.get(0),
            )
            .optional()?;
        let name = title.unwrap_or_else(|| "Una tarea".to_string());
        if overdue > 0 {
            format!("«{name}» está vencida.")
        } else {
            format!("«{name}» vence hoy.")
        }
    } else if overdue > 0 {
        format!("Tienes {count} tareas para hoy o vencidas.")
    } else {
        format!("Tienes {count} tareas que vencen hoy.")
    };

    Ok(Some(IslandNotice {
        id: db::new_id(),
        kind: "tasks".to_string(),
        title: if overdue > 0 {
            "Se acumulan tareas".to_string()
        } else {
            "Tareas de hoy".to_string()
        },
        body,
        mood: if overdue > 0 { "alert" } else { "curious" }.to_string(),
        primary_label: "Ver tareas".to_string(),
        metrics: Vec::new(),
        action: Some(IslandAction {
            label: "Ver tareas".to_string(),
            view: "tasks".to_string(),
        }),
        task_id: None,
        snooze_minutes: None,
    }))
}

fn habit_notice(conn: &Connection, today: &str) -> Result<Option<IslandNotice>, AppError> {
    let remaining: i64 = conn.query_row(
        "SELECT COUNT(*) FROM habits h
         WHERE h.archived = 0
           AND NOT EXISTS (
             SELECT 1 FROM habit_logs l WHERE l.habit_id = h.id AND l.day = ?1
           )",
        params![today],
        |row| row.get(0),
    )?;

    if remaining == 0 {
        return Ok(None);
    }

    let body = if remaining == 1 {
        "Te queda un hábito por marcar hoy.".to_string()
    } else {
        format!("Te quedan {remaining} hábitos por marcar hoy.")
    };

    Ok(Some(IslandNotice {
        id: db::new_id(),
        kind: "habits".to_string(),
        title: "Hábitos de hoy".to_string(),
        body,
        mood: "curious".to_string(),
        primary_label: "Ver hábitos".to_string(),
        metrics: Vec::new(),
        action: Some(IslandAction {
            label: "Ver hábitos".to_string(),
            view: "habits".to_string(),
        }),
        task_id: None,
        snooze_minutes: None,
    }))
}

/// Restaura la ventana principal (clic en la isla sin avisos pendientes).
#[tauri::command]
pub fn island_restore_main(app: AppHandle) -> Result<(), AppError> {
    show_main(&app)
}

/// Abre la ventana principal en una vista concreta. Solo se aceptan las
/// vistas reales de la aplicación: el payload nunca llega al router tal cual.
#[tauri::command]
pub fn island_open_view(app: AppHandle, view: String) -> Result<(), AppError> {
    if !ALLOWED_VIEWS.contains(&view.as_str()) {
        return Err(AppError::invalid("Vista de la isla no válida."));
    }
    show_main(&app)?;
    app.emit_to(island::MAIN_LABEL, "app://navigate", &view)
        .map_err(|err| AppError::new("NAVIGATE", format!("No se pudo abrir la vista: {err}")))
}

/// Salida completa: cierra la isla y la ventana principal y termina el
/// proceso.
#[tauri::command]
pub fn app_exit(app: AppHandle) {
    island::mark_exiting();
    app.exit(0);
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::TimeZone;
    use rusqlite::Connection;

    fn test_conn() -> Connection {
        let conn = Connection::open_in_memory().expect("sqlite en memoria");
        conn.execute_batch(
            "CREATE TABLE tasks (
                id TEXT PRIMARY KEY, title TEXT NOT NULL, status TEXT NOT NULL,
                priority INTEGER NOT NULL DEFAULT 1, due_date TEXT, due_time TEXT,
                source TEXT NOT NULL DEFAULT 'manual', created_at TEXT NOT NULL DEFAULT '',
                updated_at TEXT NOT NULL DEFAULT '', completed_at TEXT
             );
             CREATE TABLE habits (
                id TEXT PRIMARY KEY, name TEXT NOT NULL, archived INTEGER NOT NULL DEFAULT 0
             );
             CREATE TABLE habit_logs (
                habit_id TEXT NOT NULL, day TEXT NOT NULL
             );
             CREATE TABLE focus_sessions (
                id TEXT PRIMARY KEY, started_at TEXT NOT NULL,
                duration_seconds INTEGER NOT NULL, completed INTEGER NOT NULL DEFAULT 0
             );",
        )
        .expect("esquema de prueba");
        conn
    }

    fn insert_task(conn: &Connection, id: &str, title: &str, due: &str) {
        conn.execute(
            "INSERT INTO tasks (id, title, status, due_date) VALUES (?1, ?2, 'pending', ?3)",
            params![id, title, due],
        )
        .expect("tarea de prueba");
    }

    #[test]
    fn tarea_que_vence_hoy_se_anuncia() {
        let conn = test_conn();
        insert_task(&conn, "t1", "Informe", "2026-11-06");

        let notice = task_notice(&conn, "2026-11-06").unwrap().expect("aviso");
        assert_eq!(notice.kind, "tasks");
        assert_eq!(notice.title, "Tareas de hoy");
        assert!(notice.body.contains("Informe"));
        assert!(notice.body.contains("vence hoy"));
        assert_eq!(notice.mood, "curious");
        assert!(notice.metrics.is_empty());
        assert_eq!(
            notice.action.as_ref().map(|action| action.view.as_str()),
            Some("tasks")
        );
    }

    #[test]
    fn tarea_vencida_cambia_el_tono() {
        let conn = test_conn();
        insert_task(&conn, "t1", "Informe", "2026-11-04");

        let notice = task_notice(&conn, "2026-11-06").unwrap().expect("aviso");
        assert_eq!(notice.title, "Se acumulan tareas");
        assert!(notice.body.contains("vencida"));
        assert_eq!(notice.mood, "alert");
    }

    #[test]
    fn sin_tareas_no_hay_aviso() {
        let conn = test_conn();
        insert_task(&conn, "t1", "Futura", "2026-12-01");
        assert!(task_notice(&conn, "2026-11-06").unwrap().is_none());
    }

    #[test]
    fn habito_sin_marcar_pide_atencion() {
        let conn = test_conn();
        conn.execute(
            "INSERT INTO habits (id, name, archived) VALUES ('h1', 'Leer', 0)",
            [],
        )
        .unwrap();

        let notice = habit_notice(&conn, "2026-11-06").unwrap().expect("aviso");
        assert_eq!(notice.kind, "habits");
        assert!(notice.body.contains("un hábito"));

        conn.execute(
            "INSERT INTO habit_logs (habit_id, day) VALUES ('h1', '2026-11-06')",
            [],
        )
        .unwrap();
        assert!(habit_notice(&conn, "2026-11-06").unwrap().is_none());
    }

    #[test]
    fn habito_archivado_no_cuenta() {
        let conn = test_conn();
        conn.execute(
            "INSERT INTO habits (id, name, archived) VALUES ('h1', 'Leer', 1)",
            [],
        )
        .unwrap();
        assert!(habit_notice(&conn, "2026-11-06").unwrap().is_none());
    }

    #[test]
    fn el_resumen_sin_datos_no_inventa_metricas() {
        let conn = test_conn();
        let today = NaiveDate::parse_from_str("2026-11-06", "%Y-%m-%d").unwrap();
        let digest = daily_digest(&conn, today).expect("resumen");

        assert!(!digest.has_data);
        assert!(digest.metrics.is_empty());
        assert!(digest.body.contains("nada registrado"));
    }

    #[test]
    fn el_resumen_con_datos_usa_metricas_reales() {
        let conn = test_conn();
        let today = NaiveDate::parse_from_str("2026-11-06", "%Y-%m-%d").unwrap();
        insert_task(&conn, "t1", "Informe", "2026-11-06");
        let completed_at = Local
            .with_ymd_and_hms(2026, 11, 6, 12, 0, 0)
            .single()
            .expect("hora local")
            .to_rfc3339();
        conn.execute(
            "INSERT INTO tasks (id, title, status, completed_at)
             VALUES ('t2', 'Llamar', 'done', ?1)",
            params![completed_at],
        )
        .unwrap();

        let digest = daily_digest(&conn, today).expect("resumen");
        assert!(digest.has_data);
        assert_eq!(digest.tasks.pending, 1);
        assert_eq!(digest.tasks.due_today, 1);
        assert_eq!(digest.tasks.completed_today, 1);
        assert!(digest
            .metrics
            .iter()
            .any(|metric| metric.key == "tasks.pending"));
        assert!(digest
            .metrics
            .iter()
            .any(|metric| metric.key == "tasks.completed"));
    }

    #[test]
    fn el_resumen_limita_las_metricas_de_la_tarjeta() {
        let conn = test_conn();
        let today = NaiveDate::parse_from_str("2026-11-06", "%Y-%m-%d").unwrap();
        let noon = Local
            .with_ymd_and_hms(2026, 11, 6, 12, 0, 0)
            .single()
            .expect("hora local")
            .to_rfc3339();
        let morning = Local
            .with_ymd_and_hms(2026, 11, 6, 10, 0, 0)
            .single()
            .expect("hora local")
            .to_rfc3339();

        insert_task(&conn, "t1", "Informe", "2026-11-06");
        conn.execute(
            "INSERT INTO tasks (id, title, status, completed_at)
             VALUES ('t2', 'Llamar', 'done', ?1)",
            params![noon],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO habits (id, name, archived) VALUES ('h1', 'Leer', 0)",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO habit_logs (habit_id, day) VALUES ('h1', '2026-11-06')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO focus_sessions (id, started_at, duration_seconds, completed)
             VALUES ('f1', ?1, 1500, 1)",
            params![morning],
        )
        .unwrap();

        let digest = daily_digest(&conn, today).expect("resumen");
        assert_eq!(digest.metrics.len(), 3);
        assert_eq!(digest.metrics[0].key, "tasks.pending");
        // El detalle que no cabe en las métricas sigue presente en el texto.
        assert!(digest.body.contains("hábitos"));
        assert!(digest.body.contains("enfoque"));
    }

    #[test]
    fn solo_se_abren_vistas_conocidas() {
        assert!(ALLOWED_VIEWS.contains(&"activity"));
        assert!(ALLOWED_VIEWS.contains(&"tasks"));
        assert!(!ALLOWED_VIEWS.contains(&"../../etc"));
    }
}
