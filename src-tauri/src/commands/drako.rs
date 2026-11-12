use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter};

use crate::error::AppError;

/// Las 12 expresiones aprobadas. El backend no reenvía nada fuera de esta
/// lista: la isla y la ventana principal solo pintan caras conocidas.
const MOODS: [&str; 12] = [
    "neutral",
    "happy",
    "focused",
    "thinking",
    "sleepy",
    "overheated",
    "thirsty",
    "surprised",
    "celebrating",
    "curious",
    "processing",
    "alert",
];

const MAX_PRIORITY: u8 = 4;
const MAX_TTL_MS: u64 = 60_000;
const MAX_SOURCE_LEN: usize = 32;

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DrakoMoodEvent {
    pub mood: String,
    pub priority: u8,
    pub level: f32,
    pub source: String,
    pub seq: u64,
    pub at: i64,
    pub ttl_ms: u64,
}

fn valid_mood(mood: &str) -> bool {
    MOODS.contains(&mood)
}

/// Cambia la expresión de Drako en todas las ventanas.
///
/// La isla es otra webview: sin este puente no se enteraría de lo que pasa
/// en el chat. Se emite a todas las ventanas a propósito.
#[tauri::command]
pub fn drako_mood(app: AppHandle, event: DrakoMoodEvent) -> Result<(), AppError> {
    if !valid_mood(&event.mood) {
        return Err(AppError::invalid("Expresión de Drako desconocida."));
    }
    if event.priority > MAX_PRIORITY {
        return Err(AppError::invalid("Prioridad de expresión fuera de rango."));
    }
    if event.source.trim().is_empty() || event.source.len() > MAX_SOURCE_LEN {
        return Err(AppError::invalid("Origen de expresión no válido."));
    }
    if !event.level.is_finite() || !(0.0..=1.0).contains(&event.level) {
        return Err(AppError::invalid("Nivel de voz fuera de rango."));
    }
    if event.ttl_ms > MAX_TTL_MS {
        return Err(AppError::invalid("Duración de expresión fuera de rango."));
    }

    app.emit("drako://mood", event).map_err(|err| {
        AppError::new(
            "DRAKO_MOOD",
            format!("No se pudo emitir la expresión: {err}"),
        )
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn acepta_las_doce_expresiones() {
        for mood in MOODS {
            assert!(valid_mood(mood), "{mood} debería ser válida");
        }
    }

    #[test]
    fn rechaza_expresiones_desconocidas() {
        assert!(!valid_mood("enfadado"));
        assert!(!valid_mood(""));
        assert!(!valid_mood("Neutral"));
    }

    #[test]
    fn serializa_en_camel_case_para_la_interfaz() {
        let event = DrakoMoodEvent {
            mood: "happy".to_string(),
            priority: 4,
            level: 0.5,
            source: "chat".to_string(),
            seq: 7,
            at: 1_760_000_000_000,
            ttl_ms: 2_400,
        };
        let json = serde_json::to_string(&event).expect("serializa");
        assert!(json.contains("\"mood\":\"happy\""));
        assert!(json.contains("\"ttlMs\":2400"));
        assert!(json.contains("\"source\":\"chat\""));
    }
}
