use tauri::{AppHandle, Manager};

use crate::error::AppError;
use crate::island;

fn island_window(app: &AppHandle) -> Result<tauri::WebviewWindow, AppError> {
    app.get_webview_window(island::LABEL)
        .ok_or_else(|| AppError::new("ISLAND_MISSING", "La isla no está disponible."))
}

/// Muestra la isla y la vuelve a centrar arriba. No le da el foco.
#[tauri::command]
pub fn island_show(app: AppHandle) -> Result<(), AppError> {
    let window = island_window(&app)?;
    window
        .show()
        .map_err(|err| AppError::new("ISLAND_SHOW", format!("No se pudo mostrar la isla: {err}")))?;
    island::place_top_center(&app, &window)
        .map_err(|err| AppError::new("ISLAND_POSITION", format!("No se pudo colocar la isla: {err}")))
}

#[tauri::command]
pub fn island_hide(app: AppHandle) -> Result<(), AppError> {
    let window = island_window(&app)?;
    window
        .hide()
        .map_err(|err| AppError::new("ISLAND_HIDE", format!("No se pudo ocultar la isla: {err}")))
}

/// Restaura la ventana principal (clic en la isla sin avisos pendientes).
/// En la Fase 1 siempre restaura: todavía no existe sistema de avisos.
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
/// proceso. La Fase 4 conectará esto con el ajuste de cierre.
#[tauri::command]
pub fn app_exit(app: AppHandle) {
    island::mark_exiting();
    app.exit(0);
}
