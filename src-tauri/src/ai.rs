use std::time::{Duration, Instant};

use serde_json::{json, Value};

use crate::error::AppError;
use crate::models::AiModelInfo;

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
    /// Tiempo máximo de espera. `None` usa el valor conversacional (90 s);
    /// las tareas auxiliares como la extracción de memoria usan menos.
    pub timeout_secs: Option<u64>,
}

/// Encadena las causas de un error de transporte. `reqwest` solo muestra el
/// mensaje de nivel superior («error sending request»), que no dice nada útil:
/// la causa real (DNS, TLS, conexión rechazada) está en la cadena interna.
fn describe(err: &dyn std::error::Error) -> String {
    let mut parts = vec![err.to_string()];
    let mut source = err.source();
    while let Some(cause) = source {
        let text = cause.to_string();
        if !parts.contains(&text) {
            parts.push(text);
        }
        source = cause.source();
    }
    parts.join(" · ")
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
    let mut messages: Vec<Value> = Vec::with_capacity(request.history.len() + 2);
    messages.push(json!({ "role": "system", "content": request.system_prompt }));

    for (role, content) in &request.history {
        messages.push(json!({ "role": role, "content": content }));
    }

    messages.push(json!({ "role": "user", "content": request.user_message }));

    send_chat(
        &request.base_url,
        &request.api_key,
        &request.model,
        messages,
        request.timeout_secs.unwrap_or(90),
    )
    .await
}

/// Envía los mensajes al endpoint y devuelve el texto de la primera elección.
/// Compartido por el chat y por la transcripción de audio: mismo modelo,
/// misma URL y misma clave, sin configuración paralela.
async fn send_chat(
    base_url: &str,
    api_key: &str,
    model: &str,
    messages: Vec<Value>,
    timeout_secs: u64,
) -> Result<String, AppError> {
    if model.trim().is_empty() {
        return Err(AppError::new(
            "NO_MODEL",
            "No hay modelo configurado. Elige uno en Ajustes → Inteligencia artificial.",
        ));
    }

    let url = format!("{}/chat/completions", base_url.trim().trim_end_matches('/'));

    let timeout = timeout_secs.clamp(5, 300);
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(timeout))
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
        .bearer_auth(api_key)
        .json(&json!({
            "model": model,
            "messages": messages,
        }))
        .send()
        .await
        .map_err(|err| {
            // Un timeout casi siempre es el proveedor saturado, no un fallo
            // de configuración: conviene decirlo sin jerga técnica.
            if err.is_timeout() {
                log::warn!("IA: timeout del proveedor");
                return AppError::new(
                    "AI_TIMEOUT",
                    "El proveedor de IA tardó demasiado en responder. Inténtalo de nuevo en unos segundos.",
                );
            }
            log::warn!("IA: proveedor inalcanzable");
            AppError::new(
                "AI_UNREACHABLE",
                format!("No se pudo contactar con el proveedor de IA: {}", describe(&err)),
            )
        })?;

    let status = response.status();
    let body = response.text().await.unwrap_or_default();

    if !status.is_success() {
        return Err(status_error(status, &body));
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
        // Un contenido vacío casi nunca es un fallo de configuración: el
        // modelo puede estar saturado o haber gastado el turno en razonar.
        // Decirlo así evita que el usuario revise su clave sin motivo.
        let finish = parsed
            .get("choices")
            .and_then(|choices| choices.get(0))
            .and_then(|choice| choice.get("finish_reason"))
            .and_then(Value::as_str)
            .unwrap_or("");

        let message = if finish == "length" {
            "El proveedor cortó la respuesta por el límite de tokens y no escribió nada. \
             Prueba con otro modelo en Ajustes → Inteligencia artificial."
        } else {
            "El proveedor devolvió una respuesta vacía. Puede estar saturado o haber \
             rechazado el contenido: prueba otro modelo en Ajustes → Inteligencia artificial."
        };
        log::warn!("IA: respuesta vacía (finish_reason={finish})");
        return Err(AppError::new("AI_EMPTY", message));
    }

    Ok(content)
}

/// Traduce un estado HTTP de error a un `AppError` con código estable.
fn status_error(status: reqwest::StatusCode, body: &str) -> AppError {
    let detail = error_detail(body);

    let code = match status.as_u16() {
        401 | 403 => "INVALID_API_KEY",
        404 => "MODEL_NOT_FOUND",
        429 => "RATE_LIMITED",
        _ => "AI_ERROR",
    };

    log::warn!("IA: el proveedor respondió {} ({code})", status.as_u16());
    AppError::new(code, format!("El proveedor respondió {status}: {detail}"))
}

/// Lista los modelos que ofrece el proveedor. Es informativa: sirve para
/// elegir uno que responda, no para habilitar nada.
pub async fn list_models(base_url: &str, api_key: &str) -> Result<Vec<AiModelInfo>, AppError> {
    let url = format!("{}/models", base_url.trim().trim_end_matches('/'));

    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(20))
        .user_agent("DrakoDesk/0.1")
        .build()
        .map_err(|err| {
            AppError::new(
                "HTTP_CLIENT",
                format!("No se pudo preparar la conexión: {err}"),
            )
        })?;

    let response = client
        .get(&url)
        .bearer_auth(api_key)
        .send()
        .await
        .map_err(|err| {
            if err.is_timeout() {
                return AppError::new(
                    "AI_TIMEOUT",
                    "El proveedor tardó demasiado en listar los modelos.",
                );
            }
            AppError::new(
                "AI_UNREACHABLE",
                format!("No se pudo contactar con el proveedor: {}", describe(&err)),
            )
        })?;

    let status = response.status();
    let body = response.text().await.unwrap_or_default();

    if !status.is_success() {
        return Err(status_error(status, &body));
    }

    Ok(parse_models(&body))
}

/// Acepta el formato OpenAI (`{"data":[{"id":…}]}`) y el nativo de Gemini
/// (`{"models":[{"name":"models/…"}]}`). Devuelve la lista ordenada y sin
/// duplicados.
fn parse_models(body: &str) -> Vec<AiModelInfo> {
    let Ok(parsed) = serde_json::from_str::<Value>(body) else {
        return Vec::new();
    };

    let items = parsed
        .get("data")
        .or_else(|| parsed.get("models"))
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();

    let mut models: Vec<AiModelInfo> = items
        .iter()
        .filter_map(|item| {
            let raw = item
                .get("id")
                .or_else(|| item.get("name"))
                .and_then(Value::as_str)?;
            let id = raw.strip_prefix("models/").unwrap_or(raw).trim();
            if id.is_empty() {
                return None;
            }
            Some(AiModelInfo { id: id.to_string() })
        })
        .collect();

    models.sort_by(|a, b| a.id.cmp(&b.id));
    models.dedup_by(|a, b| a.id == b.id);
    models
}

/// Prueba mínima de un modelo: confirma que responde de verdad y cuánto
/// tarda. La latencia incluye la ida y vuelta completa.
pub async fn probe_model(
    base_url: &str,
    api_key: &str,
    model: &str,
) -> Result<(u64, String), AppError> {
    let started = Instant::now();

    let messages = vec![json!({
        "role": "user",
        "content": "Responde únicamente con la palabra ok, sin explicaciones."
    })];

    let reply = send_chat(base_url, api_key, model, messages, 45).await?;
    let latency_ms = started.elapsed().as_millis() as u64;

    Ok((latency_ms, reply.chars().take(120).collect()))
}

/// Petición de transcripción. Reutiliza el modelo, la URL y la clave ya
/// configurados para el chat: no hay un segundo modelo ni otra API.
pub struct AudioRequest<'a> {
    pub model: String,
    pub base_url: String,
    pub api_key: String,
    pub wav: &'a [u8],
    pub timeout_secs: u64,
}

/// Transcribe un WAV mono en memoria. El audio viaja como `input_audio`
/// (base64) dentro del mismo endpoint de chat completions.
pub async fn transcribe_audio(request: AudioRequest<'_>) -> Result<String, AppError> {
    let audio = base64_encode(request.wav);

    let messages = vec![
        json!({
            "role": "system",
            "content": "Eres un transcriptor literal. Devuelves únicamente el texto que se dice \
                        en el audio, en español, sin comentarios, sin comillas y sin describir \
                        el sonido. Si no se entiende nada, devuelve una cadena vacía."
        }),
        json!({
            "role": "user",
            "content": [
                { "type": "text", "text": "Transcribe este audio palabra por palabra." },
                {
                    "type": "input_audio",
                    "input_audio": { "data": audio, "format": "wav" }
                }
            ]
        }),
    ];

    let content = send_chat(
        &request.base_url,
        &request.api_key,
        &request.model,
        messages,
        request.timeout_secs,
    )
    .await
    .map_err(|err| {
        // Un contenido vacío en dictado significa que el modelo no escribió
        // nada para este audio: se dice sin hablar de claves ni de conexión.
        if err.code == "AI_EMPTY" {
            return AppError::new(
                "AI_EMPTY",
                "El proveedor no devolvió texto para este audio. Puedes reintentar o probar \
                 otro modelo en Ajustes → Inteligencia artificial.",
            );
        }
        // Un 400 por audio suele significar que el modelo elegido no admite
        // voz. Conviene decirlo sin obligar a interpretar el JSON del error.
        if err.code == "AI_ERROR" && err.message.to_lowercase().contains("audio") {
            return AppError::new(
                "AUDIO_UNSUPPORTED",
                "El proveedor rechazó el audio. Comprueba que el modelo configurado admite \
                 entrada de voz.",
            );
        }
        err
    })?;

    let text = clean_transcript(&content);
    if text.is_empty() {
        return Err(AppError::new(
            "AI_EMPTY",
            "No se pudo entender el audio. Prueba a hablar más cerca del micrófono.",
        ));
    }
    Ok(text)
}

/// Quita etiquetas y comillas que algunos modelos añaden a la transcripción.
fn clean_transcript(raw: &str) -> String {
    let mut text = raw.trim();
    let lower = text.to_lowercase();
    for prefix in ["transcripción:", "transcripcion:", "texto:"] {
        if lower.starts_with(prefix) {
            if let Some(rest) = text.get(prefix.len()..) {
                text = rest.trim();
            }
            break;
        }
    }
    text.trim_matches(['"', '“', '”']).trim().to_string()
}

const BASE64_ALPHABET: &[u8; 64] =
    b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/// Base64 estándar con relleno. Se implementa aquí para no añadir otra
/// dependencia solo por codificar el audio.
pub(crate) fn base64_encode(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = chunk.get(1).copied().unwrap_or(0) as u32;
        let b2 = chunk.get(2).copied().unwrap_or(0) as u32;
        let triple = (b0 << 16) | (b1 << 8) | b2;

        out.push(BASE64_ALPHABET[(triple >> 18) as usize & 63] as char);
        out.push(BASE64_ALPHABET[(triple >> 12) as usize & 63] as char);
        out.push(if chunk.len() > 1 {
            BASE64_ALPHABET[(triple >> 6) as usize & 63] as char
        } else {
            '='
        });
        out.push(if chunk.len() > 2 {
            BASE64_ALPHABET[triple as usize & 63] as char
        } else {
            '='
        });
    }
    out
}

#[cfg(test)]
mod tests {
    use super::{base64_encode, clean_transcript, error_detail, parse_models};

    #[test]
    fn codifica_base64_con_relleno() {
        assert_eq!(base64_encode(b""), "");
        assert_eq!(base64_encode(b"f"), "Zg==");
        assert_eq!(base64_encode(b"fo"), "Zm8=");
        assert_eq!(base64_encode(b"foo"), "Zm9v");
        assert_eq!(base64_encode(b"foobar"), "Zm9vYmFy");
        assert_eq!(base64_encode(&[0xff, 0x00, 0x7f]), "/wB/");
    }

    #[test]
    fn limpia_etiquetas_y_comillas() {
        assert_eq!(clean_transcript("  Hola, ¿qué tal?  "), "Hola, ¿qué tal?");
        assert_eq!(clean_transcript("Transcripción: Hola."), "Hola.");
        assert_eq!(clean_transcript("\"Hola.\""), "Hola.");
    }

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

    #[test]
    fn lista_modelos_en_formato_openai_sin_duplicados() {
        let body = r#"{"data":[{"id":"modelo-b"},{"id":"modelo-a"},{"id":"modelo-a"}]}"#;
        let ids: Vec<String> = parse_models(body).into_iter().map(|item| item.id).collect();
        assert_eq!(ids, vec!["modelo-a", "modelo-b"]);
    }

    #[test]
    fn lista_modelos_en_formato_gemini() {
        let body = r#"{"models":[{"name":"models/gemini-3.5-flash"},{"name":"models/gemini-3.1-flash-lite"}]}"#;
        let ids: Vec<String> = parse_models(body).into_iter().map(|item| item.id).collect();
        assert_eq!(ids, vec!["gemini-3.1-flash-lite", "gemini-3.5-flash"]);
    }

    #[test]
    fn una_lista_ilegible_no_rompe_la_prueba() {
        assert!(parse_models("no es json").is_empty());
        assert!(parse_models(r#"{"data":[]}"#).is_empty());
    }
}
