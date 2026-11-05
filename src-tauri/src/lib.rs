mod ai;
mod commands;
mod db;
mod error;
mod island;
mod models;
mod state;

use tauri::Manager;
use tauri_plugin_autostart::MacosLauncher;

use state::AppState;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_autostart::init(
            MacosLauncher::LaunchAgent,
            None,
        ))
        .setup(|app| {
            let data_dir = app.path().app_data_dir()?;
            std::fs::create_dir_all(&data_dir)?;
            let db_path = data_dir.join("drako.db");

            let conn = db::open(&db_path)?;
            app.manage(AppState::new(
                conn,
                db_path.to_string_lossy().to_string(),
                data_dir.to_string_lossy().to_string(),
            ));

            // La isla se crea después de la ventana principal (declarada en
            // tauri.conf.json) y comparte este mismo proceso, estado y SQLite.
            island::create(app.handle())?;

            // Mostrar la isla no debe robar el foco al arrancar.
            if let Some(main) = app.get_webview_window(island::MAIN_LABEL) {
                let _ = main.set_focus();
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
                if label == island::MAIN_LABEL || label == island::LABEL {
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
            commands::tasks::tasks_clear_completed,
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
            commands::memory::memories_delete,
            commands::settings::settings_get_all,
            commands::settings::settings_set,
            commands::settings::ai_config_get,
            commands::settings::ai_config_set,
            commands::settings::ai_key_set,
            commands::settings::ai_key_clear,
            commands::permissions::permissions_list,
            commands::permissions::permissions_set,
            commands::pc::pc_system_info,
            commands::pc::pc_roots,
            commands::pc::pc_list_dir,
            commands::pc::pc_open_path,
            commands::island::island_show,
            commands::island::island_hide,
            commands::island::island_restore_main,
            commands::island::app_exit,
        ])
        .run(tauri::generate_context!())
        .expect("error al iniciar Drako Desk");
}
