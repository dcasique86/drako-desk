use chrono::Timelike;
use rusqlite::{params, Connection, OptionalExtension};
use tauri::{AppHandle, Manager, State};

use crate::db;
use crate::error::AppError;
use crate::island::{self, IslandNotice};
use crate::state::AppState;

fn island_window(app: &AppHandle) -> Result<tauri::WebviewWindow, AppError> {
    app.get_webview_window(island::LABEL)
        .ok_or_else(|| AppError::new("ISLAND_MISSING", "La isla no está disponible."))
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
        .map_err(|err| AppError::new("ISLAND_SHOW", format!("No se pudo mostrar la isla: {err}")))
}

#[tauri::command]
pub fn island_hide(app: AppHandle) -> Result<(), AppError> {
    let window = island_window(&app)?;
    window
        .hide()
        .map_err(|err| AppError::new("ISLAND_HIDE", format!("No se pudo ocultar la isla: {err}")))
}

/// Cambia entre compacta, aviso y expandida: redimensiona, recentra y
/// vuelve a recortar la ventana.
#[tauri::command]
pub fn island_set_mode(app: AppHandle, mode: String) -> Result<(), AppError> {
    let parsed = island::Mode::parse(&mode)
        .ok_or_else(|| AppError::invalid("Modo de isla no válido."))?;
    let window = island_window(&app)?;
    island::place(&app, &window, parsed)
        .map_err(|err| AppError::new("ISLAND_GEOMETRY", format!("No se pudo ajustar la isla: {err}")))
}

/// Siguiente aviso pendiente, en orden de prioridad: bienvenida de la
/// sesión de Windows, tareas que vencen y hábitos sin marcar. Cada aviso
/// se marca al entregarse para no repetirse.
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

    let last_task = db::get_setting(&conn, "island.reminder.taskDay")?;
    if last_task.as_deref() != Some(today.as_str()) {
        if let Some(notice) = task_notice(&conn, &today)? {
            db::set_setting(&conn, "island.reminder.taskDay", &today)?;
            return Ok(Some(notice));
        }
    }

    let last_habit = db::get_setting(&conn, "island.reminder.habitDay")?;
    if chrono::Local::now().hour() >= 20 && last_habit.as_deref() != Some(today.as_str()) {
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
    let (greeting, body, mood) = match chrono::Local::now().hour() {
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
        _ => ("Buenas noches", "Ya es tarde. Dejemos algo listo para mañana.", "sleepy"),
    };

    IslandNotice {
        id: db::new_id(),
        kind: "welcome".to_string(),
        title: format!("{greeting}, soy Drako."),
        body: body.to_string(),
        mood: mood.to_string(),
        primary_label: "Abrir Drako".to_string(),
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
    }))
}

/// Restaura la ventana principal (clic en la isla sin avisos pendientes).
#[tauri::command]
pub fn island_restore_main(app: AppHandle) -> Result<(), AppError> {
    let main = app
        .get_webview_window(island::MAIN_LABEL)
        .ok_or_else(|| AppError::new("MAIN_MISSING", "La ventana principal no está disponible."))?;

    if !main.is_visible().unwrap_or(true) {
        main.show()
            .map_err(|err| AppError::new("MAIN_SHOW", format!("No se pudo mostrar Drako Desk: {err}")))?;
    }

    let _ = main.unminimize();
    main.set_focus()
        .map_err(|err| AppError::new("MAIN_FOCUS", format!("No se pudo enfocar Drako Desk: {err}")))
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
    use rusqlite::Connection;

    fn test_conn() -> Connection {
        let conn = Connection::open_in_memory().expect("sqlite en memoria");
        conn.execute_batch(
            "CREATE TABLE tasks (
                id TEXT PRIMARY KEY, title TEXT NOT NULL, status TEXT NOT NULL,
                priority INTEGER NOT NULL DEFAULT 1, due_date TEXT
             );
             CREATE TABLE habits (
                id TEXT PRIMARY KEY, name TEXT NOT NULL, archived INTEGER NOT NULL DEFAULT 0
             );
             CREATE TABLE habit_logs (
                habit_id TEXT NOT NULL, day TEXT NOT NULL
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
}
