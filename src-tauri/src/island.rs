use std::sync::atomic::{AtomicBool, Ordering};

use serde::Serialize;
use tauri::{
    AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder,
};

use crate::models::DigestMetric;

/// Etiqueta de la ventana de la isla. Debe coincidir con
/// `capabilities/island.json` y con el label que usa el frontend.
pub const LABEL: &str = "island";
pub const MAIN_LABEL: &str = "main";

/// Geometría (px lógicos) del contrato de la isla.
pub const COMPACT_WIDTH: f64 = 180.0;
pub const COMPACT_HEIGHT: f64 = 64.0;
pub const NOTICE_WIDTH: f64 = 560.0;
pub const NOTICE_HEIGHT: f64 = 170.0;
pub const EXPANDED_WIDTH: f64 = 560.0;
pub const EXPANDED_HEIGHT: f64 = 420.0;
pub const TOP_MARGIN: f64 = 12.0;

/// Radio de las tarjetas (aviso y expandida). La compacta es una píldora
/// y usa la mitad de su altura.
const CARD_RADIUS: f64 = 28.0;

/// Se pone en `true` solo cuando la app va a terminar de verdad. Mientras
/// esté en `false`, cerrar una ventana la oculta en lugar de destruirla.
static EXITING: AtomicBool = AtomicBool::new(false);
/// `island.enabled`: si está apagada no se muestra ni recibe avisos.
static ISLAND_ENABLED: AtomicBool = AtomicBool::new(true);
/// `app.closeBehavior = exit`: cerrar la ventana principal termina el proceso.
static EXIT_ON_CLOSE: AtomicBool = AtomicBool::new(false);

pub fn is_exiting() -> bool {
    EXITING.load(Ordering::SeqCst)
}

pub fn mark_exiting() {
    EXITING.store(true, Ordering::SeqCst);
}

pub fn island_enabled() -> bool {
    ISLAND_ENABLED.load(Ordering::SeqCst)
}

pub fn set_island_enabled(enabled: bool) {
    ISLAND_ENABLED.store(enabled, Ordering::SeqCst);
}

pub fn exit_on_close() -> bool {
    EXIT_ON_CLOSE.load(Ordering::SeqCst)
}

pub fn set_exit_on_close(enabled: bool) {
    EXIT_ON_CLOSE.store(enabled, Ordering::SeqCst);
}

/// Estados de la isla. El tamaño cambia la ventana; el contenido lo pinta
/// el frontend con el mismo nombre de estado.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Mode {
    Compact,
    Notice,
    Expanded,
}

impl Mode {
    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "compact" => Some(Self::Compact),
            "notice" => Some(Self::Notice),
            "expanded" => Some(Self::Expanded),
            _ => None,
        }
    }

    fn size(self) -> (f64, f64) {
        match self {
            Self::Compact => (COMPACT_WIDTH, COMPACT_HEIGHT),
            Self::Notice => (NOTICE_WIDTH, NOTICE_HEIGHT),
            Self::Expanded => (EXPANDED_WIDTH, EXPANDED_HEIGHT),
        }
    }

    fn radius(self, height_px: i32) -> i32 {
        match self {
            Self::Compact => height_px / 2,
            _ => (CARD_RADIUS * (height_px as f64 / self.size().1)).round() as i32,
        }
    }
}

/// Acción del botón principal de un aviso: abre la ventana principal en
/// una vista concreta. La lista de vistas válidas se valida en Rust.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IslandAction {
    pub label: String,
    pub view: String,
}

/// Aviso mostrado por la isla. `kind` decide el tono del encabezado y
/// `mood` la expresión de Drako. `metrics` solo lo usa el resumen diario.
/// `task_id` convierte el aviso en un recordatorio accionable.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IslandNotice {
    pub id: String,
    pub kind: String,
    pub title: String,
    pub body: String,
    pub mood: String,
    pub primary_label: String,
    pub metrics: Vec<DigestMetric>,
    pub action: Option<IslandAction>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub task_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub snooze_minutes: Option<i64>,
}

/// Crea la isla oculta, la coloca arriba en el centro y, si corresponde,
/// la muestra. Se crea siempre: apagarla solo la oculta, para poder
/// volver a encenderla desde Ajustes sin reiniciar.
pub fn create(app: &AppHandle, show: bool) -> tauri::Result<WebviewWindow> {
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

    place(app, &window, Mode::Compact)?;
    if show {
        window.show()?;
    }
    Ok(window)
}

/// Coloca la ventana arriba en el centro del monitor principal con el
/// tamaño y el recorte del modo indicado. Se calcula en píxeles físicos
/// para que 125 %, 150 % y multimonitor no desalineen la ventana.
pub fn place(app: &AppHandle, window: &WebviewWindow, mode: Mode) -> tauri::Result<()> {
    let Some(monitor) = app.primary_monitor()? else {
        return Ok(());
    };

    let scale = monitor.scale_factor();
    let area = monitor.work_area();
    let (logical_width, logical_height) = mode.size();

    let width = (logical_width * scale).round().max(1.0) as u32;
    let height = (logical_height * scale).round().max(1.0) as u32;
    let x = area.position.x + (area.size.width as i32 - width as i32) / 2;
    let y = area.position.y + (TOP_MARGIN * scale).round() as i32;

    // Primero el tamaño: Windows puede recolocar al cambiar dimensiones.
    window.set_size(PhysicalSize::new(width, height))?;
    window.set_position(PhysicalPosition::new(x, y))?;
    let radius = mode.radius(height as i32).max(0);
    apply_region(window, width, height, radius)?;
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

#[cfg(windows)]
fn apply_region(
    window: &WebviewWindow,
    width: u32,
    height: u32,
    radius: i32,
) -> tauri::Result<()> {
    let width = width.max(1) as i32;
    let height = height.max(1) as i32;
    // `CreateRoundRectRgn` recibe el diámetro de la elipse: 2 × radio.
    let diameter = (radius * 2).clamp(1, height);

    let hwnd = window.hwnd()?.0 as isize;
    // +1 porque el rectángulo de la región es exclusivo por la derecha/abajo.
    let region =
        unsafe { win32::CreateRoundRectRgn(0, 0, width + 1, height + 1, diameter, diameter) };
    if region != 0 {
        unsafe {
            win32::SetWindowRgn(hwnd, region, 1);
        }
    }
    Ok(())
}

#[cfg(not(windows))]
fn apply_region(
    _window: &WebviewWindow,
    _width: u32,
    _height: u32,
    _radius: i32,
) -> tauri::Result<()> {
    Ok(())
}

/// Referencia del arranque de Windows en ISO UTC, con precisión de
/// segundos. Se obtiene restando el tiempo encendido al reloj actual.
pub fn boot_reference_iso() -> String {
    #[cfg(windows)]
    {
        #[link(name = "kernel32")]
        extern "system" {
            fn GetTickCount64() -> u64;
        }
        let uptime_ms = unsafe { GetTickCount64() } as i64;
        let boot = chrono::Utc::now() - chrono::Duration::milliseconds(uptime_ms);
        boot.to_rfc3339_opts(chrono::SecondsFormat::Secs, true)
    }
    #[cfg(not(windows))]
    {
        chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Secs, true)
    }
}

/// Dos referencias son la misma sesión de Windows si no difieren más de
/// la tolerancia del contrato (120 s), que absorbe el jitter del reloj y
/// del contador de encendido.
pub fn same_boot_session(stored: Option<&str>, current: &str) -> bool {
    const TOLERANCE_SECS: i64 = 120;
    let (Some(stored), Ok(current)) = (stored, chrono::DateTime::parse_from_rfc3339(current)) else {
        return false;
    };
    let Ok(stored) = chrono::DateTime::parse_from_rfc3339(stored) else {
        return false;
    };
    (current - stored).num_seconds().abs() <= TOLERANCE_SECS
}

/// Envía un aviso a la isla. Si está apagada no se emite: la preferencia
/// del usuario manda sobre cualquier notificación.
pub fn emit_notice(app: &AppHandle, notice: &IslandNotice) {
    if !island_enabled() {
        return;
    }
    let _ = app.emit_to(LABEL, "island://notify", notice);
}

/// La ventana principal está oculta o minimizada: el usuario no está
/// viendo lo que ocurre, así que merece un aviso.
pub fn main_needs_attention(app: &AppHandle) -> bool {
    let Some(main) = app.get_webview_window(MAIN_LABEL) else {
        return false;
    };
    if !main.is_visible().unwrap_or(true) {
        return true;
    }
    main.is_minimized().unwrap_or(false)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn modos_validos_e_invalidos() {
        assert_eq!(Mode::parse("compact"), Some(Mode::Compact));
        assert_eq!(Mode::parse("notice"), Some(Mode::Notice));
        assert_eq!(Mode::parse("expanded"), Some(Mode::Expanded));
        assert_eq!(Mode::parse("grande"), None);
        assert_eq!(Mode::parse(""), None);
    }

    #[test]
    fn geometria_y_radio_por_modo() {
        assert_eq!(Mode::Compact.size(), (COMPACT_WIDTH, COMPACT_HEIGHT));
        assert_eq!(Mode::Notice.size(), (NOTICE_WIDTH, NOTICE_HEIGHT));
        assert_eq!(Mode::Expanded.size(), (EXPANDED_WIDTH, EXPANDED_HEIGHT));
        // La píldora usa la mitad de su altura; las tarjetas 28 px lógicos.
        assert_eq!(Mode::Compact.radius(64), 32);
        assert_eq!(Mode::Notice.radius(170), 28);
        assert_eq!(Mode::Expanded.radius(420), 28);
    }

    #[test]
    fn misma_sesion_de_arranque_con_tolerancia() {
        let current = "2026-11-06T04:45:33Z";
        assert!(same_boot_session(Some("2026-11-06T04:45:30Z"), current));
        assert!(same_boot_session(Some("2026-11-06T04:43:40Z"), current));
        assert!(!same_boot_session(Some("2026-11-06T04:40:00Z"), current));
        assert!(!same_boot_session(None, current));
        assert!(!same_boot_session(Some("no-es-una-fecha"), current));
    }
}
