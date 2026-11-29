use std::sync::atomic::{AtomicBool, Ordering};

use serde::Serialize;
use tauri::{AppHandle, Emitter};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};

use crate::island;

/// Atajo global para crear una tarea desde cualquier aplicación.
pub const ACCELERATOR: &str = "Ctrl+Shift+Space";

static AVAILABLE: AtomicBool = AtomicBool::new(false);

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ShortcutStatus {
    pub accelerator: String,
    pub available: bool,
}

pub fn status() -> ShortcutStatus {
    ShortcutStatus {
        accelerator: ACCELERATOR.to_string(),
        available: AVAILABLE.load(Ordering::Relaxed),
    }
}

/// Registra el atajo. Si otra aplicación ya lo usa, `register` falla y se
/// guarda el estado para avisar en Ajustes; la app sigue funcionando igual.
pub fn register(app: &AppHandle) -> bool {
    let ok = app.global_shortcut().register(ACCELERATOR).is_ok();
    AVAILABLE.store(ok, Ordering::Relaxed);
    ok
}

/// El plugin llama aquí al pulsar el atajo: trae la ventana principal al
/// frente y le pide a la vista de tareas que prepare una tarea nueva.
pub fn on_pressed(app: &AppHandle, state: ShortcutState) {
    if !matches!(state, ShortcutState::Pressed) || island::is_exiting() {
        return;
    }
    let _ = crate::commands::island::island_restore_main(app.clone());
    let _ = app.emit_to(island::MAIN_LABEL, "app://quick-task", ());
}

#[tauri::command]
pub fn shortcut_status() -> ShortcutStatus {
    status()
}
