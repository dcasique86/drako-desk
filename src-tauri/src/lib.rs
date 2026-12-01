mod ai;
mod commands;
mod db;
mod error;
mod extraction;
mod island;
mod logging;
mod models;
mod shortcuts;
mod state;
mod tray;
mod validation;
mod voice;

use tauri::Manager;
use tauri_plugin_autostart::MacosLauncher;
#[cfg(not(debug_assertions))]
use tauri_plugin_autostart::ManagerExt;

use state::AppState;

/// Argumento con el que el plugin de inicio automático abre la app. En ese
/// caso solo aparece la isla, nunca la ventana principal.
const AUTOSTART_ARG: &str = "--autostart";

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        // Debe ser el primer plugin: si ya hay una instancia viva, esta se
        // cierra antes de tocar la base de datos o crear una segunda isla.
        // En su lugar, la instancia existente trae su ventana al frente.
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if island::is_exiting() {
                return;
            }
            let _ = commands::island::island_restore_main(app.clone());
        }))
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_autostart::init(
            MacosLauncher::LaunchAgent,
            Some(vec![AUTOSTART_ARG]),
        ))
        // La isla tiene su propia posición persistida (y cambia de tamaño a
        // menudo): restaurar el estado de ventana la recolocaría mal.
        .plugin(
            tauri_plugin_window_state::Builder::new()
                .with_denylist(&[island::LABEL])
                .build(),
        )
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, _shortcut, event| {
                    shortcuts::on_pressed(app, event.state());
                })
                .build(),
        )
        .setup(|app| {
            let data_dir = app.path().app_data_dir()?;
            std::fs::create_dir_all(&data_dir)?;
            let db_path = data_dir.join("drako.db");

            // El registro es diagnóstico: si la carpeta de logs no se puede
            // resolver, la app debe arrancar igual.
            if let Ok(log_dir) = app.path().app_log_dir() {
                logging::init(&log_dir);
            }
            log::info!("Drako Desk {} arrancando", env!("CARGO_PKG_VERSION"));
            let conn = db::open(&db_path)?;

            // Los recuerdos temporales caducados hace más de un mes ya no
            // aportan nada y no deben acumularse para siempre.
            commands::memory::cleanup_stale_expired(&conn, db::today_local())?;

            // Preferencias que condicionan el arranque. Se leen antes de
            // mover la conexión al estado compartido.
            let island_enabled = db::get_setting(&conn, "island.enabled")?
                .map(|value| value != "0")
                .unwrap_or(true);
            let exit_on_close = db::get_setting(&conn, "app.closeBehavior")?
                .map(|value| value == "exit")
                .unwrap_or(false);
            island::set_island_enabled(island_enabled);
            island::set_exit_on_close(exit_on_close);

            // Inicio automático activado de fábrica. Solo se intenta una vez
            // y en la app instalada: en desarrollo registraría el binario de
            // `target/debug` en el arranque de Windows.
            #[cfg(not(debug_assertions))]
            if db::get_setting(&conn, "app.autostart.initialized")?.is_none() {
                if app.autolaunch().enable().is_ok() {
                    db::set_setting(&conn, "app.autostart.initialized", "1")?;
                }
            }

            app.manage(AppState::new(
                conn,
                db_path.to_string_lossy().to_string(),
                data_dir.to_string_lossy().to_string(),
            ));

            // La isla se crea después de la ventana principal (declarada en
            // tauri.conf.json) y comparte este mismo proceso, estado y SQLite.
            island::create(app.handle(), island_enabled)?;

            // Acceso diario: atajo global para una tarea nueva y bandeja con
            // Abrir / Isla / Salir. El atajo puede estar ocupado por otra app;
            // en ese caso la app sigue funcionando y Ajustes lo avisa.
            shortcuts::register(app.handle());
            tray::build(app.handle())?;

            // El resumen diario también debe aparecer si la app ya estaba
            // abierta cuando llegaron las 08:00.
            commands::island::start_daily_digest(app.handle().clone());

            // Las tareas con hora se convierten en recordatorios: este hilo
            // las vigila aunque la ventana principal esté oculta.
            commands::reminders::start(app.handle().clone());

            // Al arrancar con Windows solo debe verse la isla. En un arranque
            // normal se muestra la principal y se le da el foco.
            let launched_at_startup = std::env::args().any(|arg| arg == AUTOSTART_ARG);
            if let Some(main) = app.get_webview_window(island::MAIN_LABEL) {
                // Sin isla, un arranque oculto dejaría la app inaccesible.
                if launched_at_startup && island_enabled {
                    let _ = main.hide();
                } else {
                    let _ = main.show();
                    let _ = main.set_focus();
                }
            }

            Ok(())
        })
        .on_window_event(|window, event| {
            // Cerrar (X) oculta en vez de destruir. La salida real pasa por
            // `app_exit`, que marca `EXITING` y termina el proceso.
            if island::is_exiting() {
                return;
            }
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                let label = window.label();
                if label == island::MAIN_LABEL {
                    api.prevent_close();
                    // `app.closeBehavior`: mantener la isla viva o salir.
                    if island::exit_on_close() {
                        island::mark_exiting();
                        window.app_handle().exit(0);
                    } else {
                        let _ = window.hide();
                    }
                } else if label == island::LABEL {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            commands::tasks::tasks_list,
            commands::tasks::tasks_create,
            commands::tasks::tasks_update,
            commands::tasks::tasks_toggle,
            commands::tasks::tasks_delete,
            commands::tasks::tasks_restore,
            commands::tasks::tasks_defer,
            commands::tasks::tasks_clear_completed,
            commands::reminders::tasks_snooze,
            commands::search::search_all,
            commands::habits::habits_list,
            commands::habits::habits_create,
            commands::habits::habits_toggle_day,
            commands::habits::habits_archive,
            commands::habits::habits_delete,
            commands::focus::focus_sessions_list,
            commands::focus::focus_session_save,
            commands::focus::focus_stats,
            commands::chat::chat_conversations_list,
            commands::chat::chat_conversation_create,
            commands::chat::chat_conversation_rename,
            commands::chat::chat_conversation_delete,
            commands::chat::chat_messages_list,
            commands::chat::chat_message_delete,
            commands::chat::chat_send,
            commands::memory::memories_list,
            commands::memory::memories_add,
            commands::memory::memories_update,
            commands::memory::memories_confirm,
            commands::memory::memories_discard,
            commands::memory::memories_delete,
            commands::memory::memories_cleanup_expired,
            commands::actions::actions_propose,
            commands::actions::actions_confirm,
            commands::actions::actions_dismiss,
            commands::actions::actions_list,
            commands::activity::activity_report,
            commands::settings::settings_get_all,
            commands::settings::settings_set,
            commands::settings::ai_config_get,
            commands::settings::ai_config_set,
            commands::settings::ai_key_set,
            commands::settings::ai_key_clear,
            commands::settings::ai_test_connection,
            commands::permissions::permissions_list,
            commands::permissions::permissions_set,
            commands::voice::voice_status,
            commands::voice::voice_start,
            commands::voice::voice_stop,
            commands::voice::voice_cancel,
            commands::voice::voice_transcribe,
            commands::voice::voice_speak,
            commands::voice::voice_stop_speaking,
            commands::voice::voice_voices,
            commands::pc::pc_system_info,
            commands::pc::pc_roots,
            commands::pc::pc_list_dir,
            commands::pc::pc_open_path,
            commands::pc::pc_apps_list,
            commands::pc::pc_launch_app,
            commands::audit::audit_list,
            commands::audit::audit_clear,
            commands::backup::db_backup_create,
            commands::backup::db_backup_list,
            commands::backup::db_backup_delete,
            commands::backup::db_backup_restore,
            commands::backup::db_backup_reveal,
            shortcuts::shortcut_status,
            commands::island::island_show,
            commands::island::island_hide,
            commands::island::island_set_mode,
            commands::island::island_drag_by,
            commands::island::island_drag_end,
            commands::island::island_next_notice,
            commands::island::island_restore_main,
            commands::island::island_open_view,
            commands::island::app_exit,
            commands::drako::drako_mood,
        ])
        .run(tauri::generate_context!())
        .expect("error al iniciar Drako Desk");
}
