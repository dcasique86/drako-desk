use std::sync::atomic::{AtomicBool, Ordering};

use tauri::{
    AppHandle, PhysicalPosition, PhysicalSize, WebviewUrl, WebviewWindow, WebviewWindowBuilder,
};

/// Etiqueta de la ventana de la isla. Debe coincidir con
/// `capabilities/island.json` y con el label que usa el frontend.
pub const LABEL: &str = "island";
pub const MAIN_LABEL: &str = "main";

/// Geometría compacta inicial (px lógicos). La isla se redimensiona en
/// fases posteriores; estos valores son el contrato de la Fase 1.
pub const COMPACT_WIDTH: f64 = 180.0;
pub const COMPACT_HEIGHT: f64 = 64.0;
pub const TOP_MARGIN: f64 = 12.0;

/// Se pone en `true` solo cuando la app va a terminar de verdad. Mientras
/// esté en `false`, cerrar cualquier ventana la oculta en lugar de destruirla.
static EXITING: AtomicBool = AtomicBool::new(false);

pub fn is_exiting() -> bool {
    EXITING.load(Ordering::SeqCst)
}

pub fn mark_exiting() {
    EXITING.store(true, Ordering::SeqCst);
}

/// Crea la isla oculta, la coloca arriba en el centro y la muestra.
/// Se crea a propósito con `visible: false` para que nunca aparezca en una
/// posición equivocada antes de calcular su geometría.
pub fn create(app: &AppHandle) -> tauri::Result<WebviewWindow> {
    let window = WebviewWindowBuilder::new(app, LABEL, WebviewUrl::App("island.html".into()))
        .title("Drako Island")
        .inner_size(COMPACT_WIDTH, COMPACT_HEIGHT)
        .resizable(false)
        .maximizable(false)
        .minimizable(false)
        .decorations(false)
        .shadow(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .focused(false)
        .visible(false)
        .theme(Some(tauri::Theme::Dark))
        // Mismo color que el fondo de la isla: evita el destello blanco
        // al abrir y rellena las esquinas fuera del border-radius.
        .background_color(tauri::window::Color(7, 7, 10, 255))
        .build()?;

    place_top_center(app, &window)?;
    window.show()?;
    Ok(window)
}

/// Centra la isla horizontalmente sobre el área de trabajo del monitor
/// principal y le da el margen superior del contrato. Se calcula en píxeles
/// físicos para que 125 %, 150 % y multimonitor no desalineen la ventana.
pub fn place_top_center(app: &AppHandle, window: &WebviewWindow) -> tauri::Result<()> {
    let Some(monitor) = app.primary_monitor()? else {
        return Ok(());
    };

    let scale = monitor.scale_factor();
    let area = monitor.work_area();

    let width = (COMPACT_WIDTH * scale).round().max(1.0) as u32;
    let height = (COMPACT_HEIGHT * scale).round().max(1.0) as u32;
    let x = area.position.x + (area.size.width as i32 - width as i32) / 2;
    let y = area.position.y + (TOP_MARGIN * scale).round() as i32;

    // Primero el tamaño: Windows puede recolocar al cambiar dimensiones.
    window.set_size(PhysicalSize::new(width, height))?;
    window.set_position(PhysicalPosition::new(x, y))?;
    apply_pill_region(window, width, height)?;
    Ok(())
}

/// Solo existe en Windows: `CreateRoundRectRgn` + `SetWindowRgn` recortan
/// la superficie real de la ventana. El CSS redondea el contenido, pero
/// WebView2 pinta sobre todo el rectángulo; sin la región las esquinas se
/// ven cuadradas sobre el escritorio.
#[cfg(windows)]
mod win32 {
    #[link(name = "gdi32")]
    extern "system" {
        pub fn CreateRoundRectRgn(
            left: i32,
            top: i32,
            right: i32,
            bottom: i32,
            ellipse_width: i32,
            ellipse_height: i32,
        ) -> isize;
    }

    #[link(name = "user32")]
    extern "system" {
        pub fn SetWindowRgn(hwnd: isize, rgn: isize, redraw: i32) -> i32;
    }
}

/// Recorta la ventana en píldora: el radio es la mitad de la altura.
/// Tras `SetWindowRgn` el sistema es dueño de la región, así que no se
/// libera a mano. El tamaño se pasa explícito porque `set_size` se aplica
/// en el bucle de eventos y `inner_size` podría devolver el anterior.
#[cfg(windows)]
pub fn apply_pill_region(
    window: &WebviewWindow,
    width: u32,
    height: u32,
) -> tauri::Result<()> {
    let width = width.max(1) as i32;
    let height = height.max(1) as i32;
    // `CreateRoundRectRgn` recibe el diámetro de la elipse: 2 × radio.
    let diameter = height;

    let hwnd = window.hwnd()?.0 as isize;
    // +1 porque el rectángulo de la región es exclusivo por la derecha/abajo.
    let region = unsafe {
        win32::CreateRoundRectRgn(0, 0, width + 1, height + 1, diameter, diameter)
    };
    if region != 0 {
        unsafe {
            win32::SetWindowRgn(hwnd, region, 1);
        }
    }
    Ok(())
}

#[cfg(not(windows))]
pub fn apply_pill_region(
    _window: &WebviewWindow,
    _width: u32,
    _height: u32,
) -> tauri::Result<()> {
    Ok(())
}
