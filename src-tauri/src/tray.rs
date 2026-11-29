use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager};

use crate::commands::island::{app_exit, island_hide, island_restore_main, island_show};
use crate::island;

pub const TRAY_ID: &str = "drako-tray";

fn island_visible(app: &AppHandle) -> bool {
    app.get_webview_window(island::LABEL)
        .and_then(|window| window.is_visible().ok())
        .unwrap_or(false)
}

fn island_item(app: &AppHandle) -> tauri::Result<MenuItem<tauri::Wry>> {
    if !island::island_enabled() {
        return MenuItem::with_id(
            app,
            "island",
            "Isla desactivada",
            false,
            None::<&str>,
        );
    }

    if island_visible(app) {
        MenuItem::with_id(app, "island-hide", "Ocultar isla", true, None::<&str>)
    } else {
        MenuItem::with_id(app, "island-show", "Mostrar isla", true, None::<&str>)
    }
}

fn menu(app: &AppHandle) -> tauri::Result<Menu<tauri::Wry>> {
    let open = MenuItem::with_id(app, "open", "Abrir Drako", true, None::<&str>)?;
    let island = island_item(app)?;
    let quit = MenuItem::with_id(app, "quit", "Salir", true, None::<&str>)?;
    Menu::with_items(app, &[&open, &island, &quit])
}

/// Crea el icono de bandeja. Un clic izquierdo abre la ventana principal;
/// el menú permite abrirla, mostrar u ocultar la isla y salir del todo.
pub fn build(app: &AppHandle) -> tauri::Result<()> {
    let mut builder = TrayIconBuilder::with_id(TRAY_ID)
        .tooltip("Drako Desk")
        .menu(&menu(app)?)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "open" => {
                let _ = island_restore_main(app.clone());
            }
            "island-show" => {
                let _ = island_show(app.clone());
            }
            "island-hide" => {
                let _ = island_hide(app.clone());
            }
            "quit" => app_exit(app.clone()),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                let _ = island_restore_main(tray.app_handle().clone());
            }
        });

    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }

    builder.build(app)?;
    Ok(())
}

/// Rehace el menú para reflejar si la isla está activa y visible. Se llama
/// al cambiar el ajuste o al mostrar/ocultar la isla desde cualquier vía.
pub fn refresh(app: &AppHandle) {
    let Some(tray) = app.tray_by_id(TRAY_ID) else {
        return;
    };
    if let Ok(menu) = menu(app) {
        let _ = tray.set_menu(Some(menu));
    }
}
