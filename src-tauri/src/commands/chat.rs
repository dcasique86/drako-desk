use chrono::Local;
use rusqlite::{params, OptionalExtension};
use tauri::{AppHandle, State};

use crate::ai;
use crate::db;
use crate::error::AppError;
use crate::island::{self, IslandNotice};
use crate::models::{ChatMessage, ChatSendResult, Conversation};
use crate::state::AppState;

const DEFAULT_TITLE: &str = "Nueva conversación";

fn row_to_message(row: &rusqlite::Row<'_>) -> rusqlite::Result<ChatMessage> {
    Ok(ChatMessage {
        id: row.get(0)?,
        conversation_id: row.get(1)?,
        role: row.get(2)?,
        content: row.get(3)?,
        created_at: row.get(4)?,
    })
}

fn insert_message(
    conn: &rusqlite::Connection,
    conversation_id: &str,
    role: &str,
    content: &str,
) -> Result<ChatMessage, AppError> {
    let id = db::new_id();
    let now = db::now_iso();
    conn.execute(
        "INSERT INTO messages (id, conversation_id, role, content, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5)",
        params![id, conversation_id, role, content, now],
    )?;
    conn.execute(
        "UPDATE conversations SET updated_at = ?2 WHERE id = ?1",
        params![conversation_id, now],
    )?;

    Ok(ChatMessage {
        id,
        conversation_id: conversation_id.to_string(),
        role: role.to_string(),
        content: content.to_string(),
        created_at: now,
    })
}

#[tauri::command]
pub fn chat_conversations_list(state: State<'_, AppState>) -> Result<Vec<Conversation>, AppError> {
    let conn = state.conn()?;
    let mut stmt = conn.prepare(
        "SELECT id, title, created_at, updated_at FROM conversations ORDER BY updated_at DESC",
    )?;
    let rows = stmt.query_map([], |row| {
        Ok(Conversation {
            id: row.get(0)?,
            title: row.get(1)?,
            created_at: row.get(2)?,
            updated_at: row.get(3)?,
        })
    })?;

    let mut conversations = Vec::new();
    for row in rows {
        conversations.push(row?);
    }
    Ok(conversations)
}

#[tauri::command]
pub fn chat_conversation_create(
    state: State<'_, AppState>,
    title: Option<String>,
) -> Result<Conversation, AppError> {
    let title = title.unwrap_or_else(|| DEFAULT_TITLE.to_string());
    let title = title.trim();
    let title = if title.is_empty() {
        DEFAULT_TITLE.to_string()
    } else {
        title.chars().take(80).collect()
    };

    let id = db::new_id();
    let now = db::now_iso();

    let conn = state.conn()?;
    conn.execute(
        "INSERT INTO conversations (id, title, created_at, updated_at) VALUES (?1, ?2, ?3, ?3)",
        params![id, title, now],
    )?;

    Ok(Conversation {
        id,
        title,
        created_at: now.clone(),
        updated_at: now,
    })
}

#[tauri::command]
pub fn chat_conversation_rename(
    state: State<'_, AppState>,
    id: String,
    title: String,
) -> Result<Conversation, AppError> {
    let title = title.trim();
    if title.is_empty() {
        return Err(AppError::invalid("El título no puede estar vacío."));
    }
    let now = db::now_iso();

    let conn = state.conn()?;
    conn.execute(
        "UPDATE conversations SET title = ?2, updated_at = ?3 WHERE id = ?1",
        params![id, title, now],
    )?;

    conn.query_row(
        "SELECT id, title, created_at, updated_at FROM conversations WHERE id = ?1",
        params![id],
        |row| {
            Ok(Conversation {
                id: row.get(0)?,
                title: row.get(1)?,
                created_at: row.get(2)?,
                updated_at: row.get(3)?,
            })
        },
    )
    .optional()?
    .ok_or_else(|| AppError::not_found("la conversación"))
}

#[tauri::command]
pub fn chat_conversation_delete(state: State<'_, AppState>, id: String) -> Result<(), AppError> {
    let conn = state.conn()?;
    conn.execute("DELETE FROM conversations WHERE id = ?1", params![id])?;
    Ok(())
}

#[tauri::command]
pub fn chat_messages_list(
    state: State<'_, AppState>,
    conversation_id: String,
) -> Result<Vec<ChatMessage>, AppError> {
    let conn = state.conn()?;
    let mut stmt = conn.prepare(
        "SELECT id, conversation_id, role, content, created_at
         FROM messages WHERE conversation_id = ?1 ORDER BY created_at ASC, rowid ASC",
    )?;
    let rows = stmt.query_map(params![conversation_id], row_to_message)?;

    let mut messages = Vec::new();
    for row in rows {
        messages.push(row?);
    }
    Ok(messages)
}

#[tauri::command]
pub fn chat_message_delete(state: State<'_, AppState>, id: String) -> Result<(), AppError> {
    let conn = state.conn()?;
    conn.execute("DELETE FROM messages WHERE id = ?1", params![id])?;
    Ok(())
}

fn system_prompt(memories: &[String]) -> String {
    let now = Local::now();
    let fecha = now.format("%d/%m/%Y · %H:%M").to_string();

    let mut prompt = String::from(
        "Eres Drako, el asistente personal de escritorio del usuario en Windows.\n\
         Personalidad: un amigo inteligente, natural y conversador. Hablas en español, con cercanía \
         y sin adulación excesiva. Eres directo, pero cálido; no sermoneas ni usas muletillas de \
         asistente corporativo.\n\
         Estilo: frases claras y humanas. Usa listas solo cuando de verdad ayuden. Si una respuesta \
         puede ser corta, hazla corta. Nunca inventes datos: si no sabes algo, dilo con naturalidad.\n\
         Límites: en esta versión no tienes acceso a archivos, aplicaciones ni acciones del sistema. \
         No afirmes que has abierto, enviado o modificado algo. Puedes proponer acciones, pero el \
         usuario deberá ejecutarlas él mismo.\n",
    );

    prompt.push_str(&format!("Fecha y hora local: {fecha}.\n"));

    if memories.is_empty() {
        prompt.push_str("Memoria del usuario: sin notas guardadas.\n");
    } else {
        prompt.push_str("Notas que el usuario guardó en su memoria local:\n");
        for memory in memories.iter().take(40) {
            prompt.push_str(&format!("- {memory}\n"));
        }
    }

    prompt
}

#[tauri::command]
pub async fn chat_send(
    app: AppHandle,
    state: State<'_, AppState>,
    conversation_id: String,
    content: String,
) -> Result<ChatSendResult, AppError> {
    let outcome = chat_send_inner(state.inner(), conversation_id, content).await;

    // La isla solo avisa de lo que requiere atención: un fallo real o una
    // respuesta que llega con la ventana principal oculta. Nunca cada mensaje.
    match &outcome {
        Ok(_) if island::main_needs_attention(&app) => {
            island::emit_notice(
                &app,
                &IslandNotice {
                    id: db::new_id(),
                    kind: "ai".to_string(),
                    title: "Respuesta lista".to_string(),
                    body: "Abrí Drako para leerla.".to_string(),
                    mood: "happy".to_string(),
                    primary_label: "Leer".to_string(),
                },
            );
        }
        Err(err) if err.code != "INVALID" => {
            island::emit_notice(
                &app,
                &IslandNotice {
                    id: db::new_id(),
                    kind: "ai".to_string(),
                    title: "No pude responder".to_string(),
                    body: short(&err.message, 140),
                    mood: "alert".to_string(),
                    primary_label: "Ver detalle".to_string(),
                },
            );
        }
        _ => {}
    }

    outcome
}

/// Recorta un texto para que quepa en un aviso de una línea.
fn short(text: &str, max: usize) -> String {
    let cleaned = text.replace(['\n', '\r'], " ");
    if cleaned.chars().count() <= max {
        return cleaned;
    }
    let trimmed: String = cleaned.chars().take(max.saturating_sub(1)).collect();
    format!("{trimmed}…")
}

async fn chat_send_inner(
    state: &AppState,
    conversation_id: String,
    content: String,
) -> Result<ChatSendResult, AppError> {
    let content = content.trim().to_string();
    if content.is_empty() {
        return Err(AppError::invalid("El mensaje está vacío."));
    }
    if content.chars().count() > 8000 {
        return Err(AppError::invalid(
            "El mensaje es demasiado largo (máximo 8000 caracteres).",
        ));
    }

    let (user_message, history, memories, provider, model, base_url) = {
        let conn = state.conn()?;

        let title: String = conn
            .query_row(
                "SELECT title FROM conversations WHERE id = ?1",
                params![conversation_id],
                |row| row.get(0),
            )
            .optional()?
            .ok_or_else(|| AppError::not_found("la conversación"))?;

        let user_message = insert_message(&conn, &conversation_id, "user", &content)?;

        if title == DEFAULT_TITLE {
            let new_title: String = content.chars().take(48).collect();
            conn.execute(
                "UPDATE conversations SET title = ?2 WHERE id = ?1",
                params![conversation_id, new_title],
            )?;
        }

        let mut stmt = conn.prepare(
            "SELECT role, content FROM (
                 SELECT role, content, created_at, rowid
                 FROM messages WHERE conversation_id = ?1
                 ORDER BY created_at DESC, rowid DESC LIMIT 40
             ) ORDER BY created_at ASC, rowid ASC",
        )?;
        let history: Vec<(String, String)> = stmt
            .query_map(params![conversation_id], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })?
            .collect::<Result<Vec<_>, _>>()?;

        let mut memory_stmt =
            conn.prepare("SELECT content FROM memories ORDER BY created_at DESC LIMIT 40")?;
        let memories: Vec<String> = memory_stmt
            .query_map([], |row| row.get::<_, String>(0))?
            .collect::<Result<Vec<_>, _>>()?;

        let provider = db::get_setting(&conn, "ai.provider")?.unwrap_or_else(|| "none".to_string());
        let model = db::get_setting(&conn, "ai.model")?.unwrap_or_default();
        let base_url = db::get_setting(&conn, "ai.baseUrl")?
            .unwrap_or_else(|| db::DEFAULT_AI_BASE_URL.to_string());

        (user_message, history, memories, provider, model, base_url)
    };

    if provider == "none" {
        return Err(AppError::new(
            "NO_PROVIDER",
            "No hay proveedor de IA configurado. Ve a Ajustes → Inteligencia artificial.",
        ));
    }

    let api_key = ai::get_key(&provider)?;

    // El último mensaje del historial es el que acaba de escribir el usuario:
    // se excluye para no duplicarlo al enviar `user_message` aparte.
    let history_slice = match history.last() {
        Some((role, text)) if role == "user" && text == &content => &history[..history.len() - 1],
        _ => &history[..],
    };

    let reply = ai::complete(ai::CompletionRequest {
        model,
        base_url,
        api_key,
        system_prompt: system_prompt(&memories),
        history: history_slice.to_vec(),
        user_message: content,
    })
    .await?;

    let assistant_message = {
        let conn = state.conn()?;
        insert_message(&conn, &conversation_id, "assistant", &reply)?
    };

    Ok(ChatSendResult {
        user_message,
        assistant_message,
    })
}

#[cfg(test)]
mod tests {
    use super::short;

    #[test]
    fn limpia_saltos_de_linea() {
        assert_eq!(short("hola\nmundo\r\n", 40), "hola mundo  ");
    }

    #[test]
    fn recorta_y_agrega_elipsis() {
        let text = "a".repeat(200);
        let result = short(&text, 10);
        assert_eq!(result.chars().count(), 10);
        assert!(result.ends_with('…'));
    }

    #[test]
    fn deja_intacto_lo_que_cabe() {
        assert_eq!(short("respuesta corta", 140), "respuesta corta");
    }
}
