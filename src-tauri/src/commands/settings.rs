use std::collections::HashMap;

use tauri::{AppHandle, Manager, State};

use crate::ai;
use crate::db;
use crate::error::AppError;
use crate::island;
use crate::models::{AiConfig, AiConfigInput, AiConnectionTest};
use crate::state::AppState;

const ALLOWED_PROVIDERS: [&str; 3] = ["openai", "compatible", "none"];
const EDITABLE_KEYS: [&str; 12] = [
    "ai.provider",
    "ai.model",
    "ai.baseUrl",
    "ai.memoryExtraction",
    "ui.density",
    "app.onboarding",
    "island.enabled",
    "island.digest.enabled",
    "app.closeBehavior",
    "voice.tts.enabled",
    "voice.tts.voice",
    "voice.maxSeconds",
];

#[tauri::command]
pub fn settings_get_all(state: State<'_, AppState>) -> Result<HashMap<String, String>, AppError> {
    let conn = state.conn()?;
    let mut stmt = conn.prepare("SELECT key, value FROM settings")?;
    let rows = stmt.query_map([], |row| {
        Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
    })?;

    let mut map = HashMap::new();
    for row in rows {
        let (key, value) = row?;
        map.insert(key, value);
    }
    Ok(map)
}

#[tauri::command]
pub fn settings_set(
    app: AppHandle,
    state: State<'_, AppState>,
    key: String,
    value: String,
) -> Result<(), AppError> {
    if !EDITABLE_KEYS.contains(&key.as_str()) {
        return Err(AppError::invalid("Ajuste no permitido."));
    }
    if key == "ui.density" && value != "comfortable" && value != "compact" {
        return Err(AppError::invalid("Densidad no válida."));
    }
    if key == "island.enabled" && value != "0" && value != "1" {
        return Err(AppError::invalid("Valor no válido para la isla."));
    }
    if key == "ai.memoryExtraction" && value != "0" && value != "1" {
        return Err(AppError::invalid("Valor no válido para la extracción de memoria."));
    }
    if key == "island.digest.enabled" && value != "0" && value != "1" {
        return Err(AppError::invalid("Valor no válido para el resumen diario."));
    }
    if key == "app.closeBehavior" && value != "keep-island" && value != "exit" {
        return Err(AppError::invalid("Comportamiento de cierre no válido."));
    }
    if key == "voice.tts.enabled" && value != "0" && value != "1" {
        return Err(AppError::invalid("Valor no válido para la lectura en voz alta."));
    }
    if key == "voice.tts.voice" && value.chars().count() > 200 {
        return Err(AppError::invalid("El nombre de la voz es demasiado largo."));
    }
    if key == "voice.maxSeconds" {
        let seconds = value
            .parse::<u32>()
            .map_err(|_| AppError::invalid("La duración máxima debe ser un número entero."))?;
        if !(5..=60).contains(&seconds) {
            return Err(AppError::invalid(
                "La duración máxima del dictado debe estar entre 5 y 60 segundos.",
            ));
        }
    }

    {
        let conn = state.conn()?;
        db::set_setting(&conn, &key, &value)?;
    }

    // Efectos inmediatos: no hace falta reiniciar la app.
    match key.as_str() {
        "island.enabled" => {
            let enabled = value == "1";
            island::set_island_enabled(enabled);
            if let Some(window) = app.get_webview_window(island::LABEL) {
                if enabled {
                    let _ = window.show();
                } else {
                    let _ = window.hide();
                }
            }
            crate::tray::refresh(&app);
        }
        "app.closeBehavior" => island::set_exit_on_close(value == "exit"),
        _ => {}
    }

    Ok(())
}

#[tauri::command]
pub fn ai_config_get(state: State<'_, AppState>) -> Result<AiConfig, AppError> {
    let conn = state.conn()?;
    let provider = db::get_setting(&conn, "ai.provider")?.unwrap_or_else(|| "none".to_string());
    let model = db::get_setting(&conn, "ai.model")?.unwrap_or_default();
    let base_url = db::get_setting(&conn, "ai.baseUrl")?
        .unwrap_or_else(|| db::DEFAULT_AI_BASE_URL.to_string());
    drop(conn);

    Ok(AiConfig {
        has_key: ai::has_key(&provider),
        provider,
        model,
        base_url,
    })
}

fn validate_base_url(value: &str) -> Result<String, AppError> {
    let trimmed = value.trim().trim_end_matches('/').to_string();
    if trimmed.is_empty() {
        return Err(AppError::invalid("La URL base no puede estar vacía."));
    }
    let https = trimmed.starts_with("https://");
    let local = trimmed.starts_with("http://localhost") || trimmed.starts_with("http://127.0.0.1");
    if !https && !local {
        return Err(AppError::invalid(
            "La URL base debe usar https:// (solo se permite http:// en localhost).",
        ));
    }
    Ok(trimmed)
}

#[tauri::command]
pub fn ai_config_set(
    state: State<'_, AppState>,
    input: AiConfigInput,
) -> Result<AiConfig, AppError> {
    if !ALLOWED_PROVIDERS.contains(&input.provider.as_str()) {
        return Err(AppError::invalid("Proveedor no soportado."));
    }

    let model = input.model.trim().to_string();
    if model.chars().count() > 120 {
        return Err(AppError::invalid("Nombre de modelo demasiado largo."));
    }

    let base_url = if input.provider == "none" {
        db::DEFAULT_AI_BASE_URL.to_string()
    } else {
        validate_base_url(&input.base_url)?
    };

    {
        let conn = state.conn()?;
        db::set_setting(&conn, "ai.provider", &input.provider)?;
        db::set_setting(&conn, "ai.model", &model)?;
        db::set_setting(&conn, "ai.baseUrl", &base_url)?;
    }

    Ok(AiConfig {
        has_key: ai::has_key(&input.provider),
        provider: input.provider,
        model,
        base_url,
    })
}

#[tauri::command]
pub fn ai_key_set(provider: String, key: String) -> Result<(), AppError> {
    if !ALLOWED_PROVIDERS.contains(&provider.as_str()) || provider == "none" {
        return Err(AppError::invalid(
            "Proveedor no válido para guardar una clave.",
        ));
    }
    ai::set_key(&provider, &key)
}

#[tauri::command]
pub fn ai_key_clear(provider: String) -> Result<(), AppError> {
    if !ALLOWED_PROVIDERS.contains(&provider.as_str()) {
        return Err(AppError::invalid("Proveedor no válido."));
    }
    ai::clear_key(&provider)
}

/// Comprueba la conexión real con el proveedor: lista los modelos
/// disponibles y hace una petición mínima con el modelo indicado (o el
/// guardado). No modifica la configuración ni gasta un dictado.
#[tauri::command]
pub async fn ai_test_connection(
    state: State<'_, AppState>,
    model: Option<String>,
) -> Result<AiConnectionTest, AppError> {
    let (provider, saved_model, base_url) = {
        let conn = state.conn()?;
        let provider = db::get_setting(&conn, "ai.provider")?.unwrap_or_else(|| "none".to_string());
        let saved_model = db::get_setting(&conn, "ai.model")?.unwrap_or_default();
        let base_url = db::get_setting(&conn, "ai.baseUrl")?
            .unwrap_or_else(|| db::DEFAULT_AI_BASE_URL.to_string());
        (provider, saved_model, base_url)
    };

    if provider == "none" {
        return Err(AppError::new(
            "NO_PROVIDER",
            "Elige un proveedor de IA, guarda la configuración y añade una clave.",
        ));
    }

    let api_key = ai::get_key(&provider)?;

    let model = model
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
        .unwrap_or(saved_model);

    if model.is_empty() {
        return Err(AppError::new(
            "NO_MODEL",
            "No hay modelo configurado. Escribe uno y guarda la configuración.",
        ));
    }

    // La lista es informativa: si falla, la prueba del modelo sigue en pie.
    let (models, models_error) = match ai::list_models(&base_url, &api_key).await {
        Ok(models) => (models, None),
        Err(err) => (Vec::new(), Some(err.message)),
    };

    let (ok, latency_ms, detail, error) = match ai::probe_model(&base_url, &api_key, &model).await {
        Ok((latency_ms, reply)) => (true, latency_ms, reply, None),
        Err(err) => (false, 0, String::new(), Some(err.message)),
    };

    Ok(AiConnectionTest {
        ok,
        model,
        latency_ms,
        detail,
        error,
        models,
        models_error,
    })
}
