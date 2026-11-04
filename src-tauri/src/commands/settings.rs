use std::collections::HashMap;

use tauri::State;

use crate::ai;
use crate::db;
use crate::error::AppError;
use crate::models::{AiConfig, AiConfigInput};
use crate::state::AppState;

const ALLOWED_PROVIDERS: [&str; 3] = ["openai", "compatible", "none"];
const EDITABLE_KEYS: [&str; 5] = [
    "ai.provider",
    "ai.model",
    "ai.baseUrl",
    "ui.density",
    "app.onboarding",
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

    let conn = state.conn()?;
    db::set_setting(&conn, &key, &value)?;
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
