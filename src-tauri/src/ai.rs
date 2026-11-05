use std::time::Duration;

use serde_json::{json, Value};

use crate::error::AppError;

const KEYRING_SERVICE: &str = "com.drako.desk";
const KEYRING_ACCOUNT_PREFIX: &str = "ai.";

fn entry(provider: &str) -> Result<keyring::Entry, AppError> {
    keyring::Entry::new(
        KEYRING_SERVICE,
        &format!("{KEYRING_ACCOUNT_PREFIX}{provider}"),
    )
    .map_err(|err| {
        AppError::new(
            "KEYRING_UNAVAILABLE",
            format!("No se pudo acceder al Administrador de credenciales: {err}"),
        )
    })
}

pub fn has_key(provider: &str) -> bool {
    entry(provider)
        .and_then(|entry| {
            entry
                .get_password()
                .map_err(|_| AppError::new("NO_API_KEY", "sin clave"))
        })
        .map(|key| !key.trim().is_empty())
        .unwrap_or(false)
}

pub fn get_key(provider: &str) -> Result<String, AppError> {
    let entry = entry(provider)?;
    match entry.get_password() {
        Ok(key) if !key.trim().is_empty() => Ok(key),
        _ => Err(AppError::new(
            "NO_API_KEY",
            "No hay ninguna clave de API guardada. Añádela en Ajustes → Inteligencia artificial.",
        )),
    }
}

pub fn set_key(provider: &str, key: &str) -> Result<(), AppError> {
    let key = key.trim();
    if key.len() < 10 {
        return Err(AppError::invalid("La clave parece demasiado corta."));
    }
    entry(provider)?.set_password(key).map_err(|err| {
        AppError::new(
            "KEYRING_WRITE",
            format!("No se pudo guardar la clave: {err}"),
        )
    })
}

pub fn clear_key(provider: &str) -> Result<(), AppError> {
    match entry(provider)?.delete_credential() {
        Ok(()) => Ok(()),
        Err(keyring::Error::NoEntry) => Ok(()),
        Err(err) => Err(AppError::new(
            "KEYRING_DELETE",
            format!("No se pudo eliminar la clave: {err}"),
        )),
    }
}

pub struct CompletionRequest {
    pub model: String,
    pub base_url: String,
    pub api_key: String,
    pub system_prompt: String,
    pub history: Vec<(String, String)>,
    pub user_message: String,
}

/// Extrae el mensaje legible de un cuerpo de error.
/// Algunos proveedores (Gemini) envuelven el objeto `error` en un array,
/// así que se acepta tanto `{"error": …}` como `[{"error": …}]`.
fn error_detail(body: &str) -> String {
    serde_json::from_str::<Value>(body)
        .ok()
        .and_then(|value| {
            let root = value.get(0).unwrap_or(&value);
            root.get("error")
                .and_then(|error| error.get("message"))
                .and_then(|message| message.as_str())
                .map(str::to_string)
        })
        .unwrap_or_else(|| body.chars().take(300).collect())
}

/// Llamada real al endpoint compatible con OpenAI Chat Completions.
/// No hay respuestas de relleno: si el proveedor falla, el error se propaga.
pub async fn complete(request: CompletionRequest) -> Result<String, AppError> {
    if request.model.trim().is_empty() {
        return Err(AppError::new(
            "NO_MODEL",
            "No hay modelo configurado. Elige uno en Ajustes → Inteligencia artificial.",
        ));
    }

    let mut messages: Vec<Value> = Vec::with_capacity(request.history.len() + 2);
    messages.push(json!({ "role": "system", "content": request.system_prompt }));

    for (role, content) in &request.history {
        messages.push(json!({ "role": role, "content": content }));
    }

    messages.push(json!({ "role": "user", "content": request.user_message }));

    let url = format!(
        "{}/chat/completions",
        request.base_url.trim().trim_end_matches('/')
    );

    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(90))
        .user_agent("DrakoDesk/0.1")
        .build()
        .map_err(|err| {
            AppError::new(
                "HTTP_CLIENT",
                format!("No se pudo preparar la conexión: {err}"),
            )
        })?;

    let response = client
        .post(&url)
        .bearer_auth(&request.api_key)
        .json(&json!({
            "model": request.model,
            "messages": messages,
        }))
        .send()
        .await
        .map_err(|err| {
            AppError::new(
                "AI_UNREACHABLE",
                format!("No se pudo contactar con el proveedor de IA: {err}"),
            )
        })?;

    let status = response.status();
    let body = response.text().await.unwrap_or_default();

    if !status.is_success() {
        let detail = error_detail(&body);

        let code = match status.as_u16() {
            401 | 403 => "INVALID_API_KEY",
            404 => "MODEL_NOT_FOUND",
            429 => "RATE_LIMITED",
            _ => "AI_ERROR",
        };

        return Err(AppError::new(
            code,
            format!("El proveedor respondió {status}: {detail}"),
        ));
    }

    let parsed: Value = serde_json::from_str(&body)?;
    let content = parsed
        .get("choices")
        .and_then(|choices| choices.get(0))
        .and_then(|choice| choice.get("message"))
        .and_then(|message| message.get("content"))
        .and_then(|content| content.as_str())
        .unwrap_or("")
        .trim()
        .to_string();

    if content.is_empty() {
        return Err(AppError::new(
            "AI_EMPTY",
            "El proveedor devolvió una respuesta vacía.",
        ));
    }

    Ok(content)
}

#[cfg(test)]
mod tests {
    use super::error_detail;

    #[test]
    fn lee_el_error_envuelto_en_array() {
        let body = r#"[{"error":{"code":503,"message":"modelo saturado","status":"UNAVAILABLE"}}]"#;
        assert_eq!(error_detail(body), "modelo saturado");
    }

    #[test]
    fn lee_el_error_en_objeto_plano() {
        let body = r#"{"error":{"code":400,"message":"Please pass a valid API key"}}"#;
        assert_eq!(error_detail(body), "Please pass a valid API key");
    }

    #[test]
    fn conserva_el_texto_si_no_es_json() {
        assert_eq!(error_detail("texto plano del servidor"), "texto plano del servidor");
    }
}
