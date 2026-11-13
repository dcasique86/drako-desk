use rusqlite::{params, Connection};
use serde::Serialize;
use tauri::State;

use crate::error::AppError;
use crate::state::AppState;

/// Resultados por grupo. La interfaz los muestra en este mismo orden.
const LIMIT_PER_GROUP: i64 = 6;
const MIN_QUERY_CHARS: usize = 2;
const MAX_QUERY_CHARS: usize = 120;
const MAX_TOKENS: usize = 8;
const MAX_TOKEN_CHARS: usize = 40;

/// Palabras que no aportan a una búsqueda por relevancia. Solo se descartan
/// cuando la consulta tiene más de una palabra.
const STOPWORDS: [&str; 27] = [
    "a", "al", "con", "de", "del", "el", "en", "es", "la", "las", "le", "les", "lo", "los", "o",
    "para", "por", "que", "se", "son", "su", "sus", "un", "una", "unas", "unos", "y",
];

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskHit {
    pub id: String,
    pub title: String,
    pub status: String,
    pub due_date: Option<String>,
    pub due_time: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HabitHit {
    pub id: String,
    pub name: String,
    pub archived: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MemoryHit {
    pub id: String,
    pub content: String,
    pub kind: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MessageHit {
    pub id: String,
    pub conversation_id: String,
    pub conversation_title: String,
    pub content: String,
    pub role: String,
    pub created_at: String,
}

#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchResults {
    pub tasks: Vec<TaskHit>,
    pub habits: Vec<HabitHit>,
    pub memories: Vec<MemoryHit>,
    pub messages: Vec<MessageHit>,
}

/// Convierte lo que escribe el usuario en una consulta FTS5 segura: cada
/// palabra se busca como prefijo y todas deben aparecer. Nunca se interpola
/// texto libre en el SQL, solo en el parámetro `MATCH`.
fn match_expression(query: &str) -> Option<String> {
    let mut tokens: Vec<String> = query
        .split(|c: char| !c.is_alphanumeric())
        .filter(|token| !token.is_empty())
        .map(|token| token.to_lowercase())
        .collect();

    if tokens.len() > 1 {
        tokens.retain(|token| !STOPWORDS.contains(&token.as_str()));
    }

    let tokens: Vec<String> = tokens
        .into_iter()
        .take(MAX_TOKENS)
        .map(|token| token.chars().take(MAX_TOKEN_CHARS).collect::<String>())
        .filter(|token| !token.is_empty())
        .collect();

    if tokens.is_empty() {
        return None;
    }

    Some(
        tokens
            .iter()
            .map(|token| format!("\"{token}\"*"))
            .collect::<Vec<_>>()
            .join(" "),
    )
}

pub(crate) fn search(conn: &Connection, query: &str) -> Result<SearchResults, AppError> {
    let trimmed = query.trim();
    if trimmed.chars().count() > MAX_QUERY_CHARS {
        return Err(AppError::invalid(
            "La búsqueda es demasiado larga (máximo 120 caracteres).",
        ));
    }
    if trimmed.chars().count() < MIN_QUERY_CHARS {
        return Ok(SearchResults::default());
    }

    let Some(expression) = match_expression(trimmed) else {
        return Ok(SearchResults::default());
    };

    let tasks = conn
        .prepare(
            "SELECT t.id, t.title, t.status, t.due_date, t.due_time
             FROM search_fts
             JOIN tasks t ON t.id = search_fts.ref_id
             WHERE search_fts.kind = 'task' AND search_fts MATCH ?1
             ORDER BY rank
             LIMIT ?2",
        )?
        .query_map(params![expression, LIMIT_PER_GROUP], |row| {
            Ok(TaskHit {
                id: row.get(0)?,
                title: row.get(1)?,
                status: row.get(2)?,
                due_date: row.get(3)?,
                due_time: row.get(4)?,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;

    let habits = conn
        .prepare(
            "SELECT h.id, h.name, h.archived
             FROM search_fts
             JOIN habits h ON h.id = search_fts.ref_id
             WHERE search_fts.kind = 'habit' AND search_fts MATCH ?1
             ORDER BY rank
             LIMIT ?2",
        )?
        .query_map(params![expression, LIMIT_PER_GROUP], |row| {
            Ok(HabitHit {
                id: row.get(0)?,
                name: row.get(1)?,
                archived: row.get::<_, i64>(2)? != 0,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;

    let memories = conn
        .prepare(
            "SELECT m.id, m.content, m.kind
             FROM search_fts
             JOIN memories m ON m.id = search_fts.ref_id
             WHERE search_fts.kind = 'memory' AND search_fts MATCH ?1
             ORDER BY rank
             LIMIT ?2",
        )?
        .query_map(params![expression, LIMIT_PER_GROUP], |row| {
            Ok(MemoryHit {
                id: row.get(0)?,
                content: row.get(1)?,
                kind: row.get(2)?,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;

    let messages = conn
        .prepare(
            "SELECT m.id, m.conversation_id, c.title, m.content, m.role, m.created_at
             FROM search_fts
             JOIN messages m ON m.id = search_fts.ref_id
             JOIN conversations c ON c.id = m.conversation_id
             WHERE search_fts.kind = 'message' AND search_fts MATCH ?1
             ORDER BY rank
             LIMIT ?2",
        )?
        .query_map(params![expression, LIMIT_PER_GROUP], |row| {
            Ok(MessageHit {
                id: row.get(0)?,
                conversation_id: row.get(1)?,
                conversation_title: row.get(2)?,
                content: row.get(3)?,
                role: row.get(4)?,
                created_at: row.get(5)?,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;

    Ok(SearchResults {
        tasks,
        habits,
        memories,
        messages,
    })
}

#[tauri::command]
pub fn search_all(state: State<'_, AppState>, query: String) -> Result<SearchResults, AppError> {
    let conn = state.conn()?;
    search(&conn, &query)
}

#[cfg(test)]
mod tests {
    use super::*;
    use rusqlite::Connection;
    use std::path::{Path, PathBuf};

    fn test_conn() -> (Connection, PathBuf) {
        let path = std::env::temp_dir().join(format!("drako-search-{}.db", crate::db::new_id()));
        let conn = crate::db::open(&path).expect("base de prueba");
        (conn, path)
    }

    fn cleanup(path: &Path) {
        for suffix in ["", "-wal", "-shm"] {
            let _ = std::fs::remove_file(format!("{}{}", path.display(), suffix));
        }
    }

    fn task(conn: &Connection, id: &str, title: &str, notes: Option<&str>) {
        conn.execute(
            "INSERT INTO tasks (id, title, notes, status, priority, created_at, updated_at)
             VALUES (?1, ?2, ?3, 'pending', 1, '2026-11-12T10:00:00Z', '2026-11-12T10:00:00Z')",
            params![id, title, notes],
        )
        .expect("tarea");
    }

    fn habit(conn: &Connection, id: &str, name: &str) {
        conn.execute(
            "INSERT INTO habits (id, name, color, target_per_week, created_at)
             VALUES (?1, ?2, '#ff7a45', 7, '2026-11-12T10:00:00Z')",
            params![id, name],
        )
        .expect("hábito");
    }

    fn memory(conn: &Connection, id: &str, kind: &str, content: &str) {
        conn.execute(
            "INSERT INTO memories (id, kind, content, created_at)
             VALUES (?1, ?2, ?3, '2026-11-12T10:00:00Z')",
            params![id, kind, content],
        )
        .expect("recuerdo");
    }

    fn conversation(conn: &Connection, id: &str, title: &str) {
        conn.execute(
            "INSERT INTO conversations (id, title, created_at, updated_at)
             VALUES (?1, ?2, '2026-11-12T10:00:00Z', '2026-11-12T10:00:00Z')",
            params![id, title],
        )
        .expect("conversación");
    }

    fn message(conn: &Connection, id: &str, conversation_id: &str, content: &str) {
        conn.execute(
            "INSERT INTO messages (id, conversation_id, role, content, created_at)
             VALUES (?1, ?2, 'user', ?3, '2026-11-12T10:00:00Z')",
            params![id, conversation_id, content],
        )
        .expect("mensaje");
    }

    #[test]
    fn encuentra_tareas_por_titulo_notas_y_prefijo() {
        let (conn, path) = test_conn();
        task(
            &conn,
            "t1",
            "Revisar el informe mensual",
            Some("Incluye gráficos"),
        );

        let found = search(&conn, "informe").expect("buscar");
        assert_eq!(found.tasks.len(), 1);
        assert_eq!(found.tasks[0].id, "t1");

        // Prefijo: "inf" ya encuentra "informe".
        assert_eq!(search(&conn, "inf").expect("prefijo").tasks.len(), 1);
        // Sin acento encuentra "gráficos" en las notas.
        assert_eq!(search(&conn, "graficos").expect("notas").tasks.len(), 1);
        // Una sola letra no busca.
        assert!(search(&conn, "x").expect("corta").tasks.is_empty());

        drop(conn);
        cleanup(&path);
    }

    #[test]
    fn mantiene_el_indice_al_editar_y_borrar() {
        let (conn, path) = test_conn();
        task(&conn, "t1", "Revisar el informe", None);

        conn.execute(
            "UPDATE tasks SET title = 'Preparar la presentación' WHERE id = 't1'",
            [],
        )
        .expect("editar");

        assert!(search(&conn, "informe").expect("viejo").tasks.is_empty());
        assert_eq!(
            search(&conn, "presentacion").expect("nuevo").tasks.len(),
            1
        );

        conn.execute("DELETE FROM tasks WHERE id = 't1'", [])
            .expect("borrar");
        assert!(search(&conn, "presentacion").expect("borrada").tasks.is_empty());

        drop(conn);
        cleanup(&path);
    }

    #[test]
    fn busca_en_habitos_recuerdos_y_mensajes() {
        let (conn, path) = test_conn();
        habit(&conn, "h1", "Leer 20 minutos");
        memory(&conn, "m1", "preference", "Prefiere respuestas cortas");
        conversation(&conn, "c1", "Plan semanal");
        message(&conn, "msg1", "c1", "El lunes reviso el presupuesto");

        assert_eq!(search(&conn, "leer").expect("hábito").habits.len(), 1);
        assert_eq!(
            search(&conn, "respuestas").expect("recuerdo").memories.len(),
            1
        );

        let messages = search(&conn, "presupuesto").expect("mensaje");
        assert_eq!(messages.messages.len(), 1);
        assert_eq!(messages.messages[0].conversation_id, "c1");
        assert_eq!(messages.messages[0].conversation_title, "Plan semanal");

        // Al borrar la conversación, sus mensajes desaparecen del índice.
        conn.execute("DELETE FROM conversations WHERE id = 'c1'", [])
            .expect("borrar conversación");
        assert!(search(&conn, "presupuesto")
            .expect("sin mensajes")
            .messages
            .is_empty());

        drop(conn);
        cleanup(&path);
    }

    #[test]
    fn las_palabras_vacias_no_impiden_encontrar() {
        let (conn, path) = test_conn();
        task(&conn, "t1", "Revisar el informe", None);

        // "el" es una palabra vacía: solo cuenta "informe".
        assert_eq!(search(&conn, "el informe").expect("consulta").tasks.len(), 1);

        drop(conn);
        cleanup(&path);
    }

    #[test]
    fn los_caracteres_especiales_no_rompen_la_consulta() {
        let (conn, path) = test_conn();
        task(&conn, "t1", "Revisar el informe", None);

        assert!(search(&conn, "informe\"; DROP TABLE tasks; --").is_ok());
        // La tabla sigue existiendo y la búsqueda normal funciona.
        assert_eq!(search(&conn, "informe").expect("normal").tasks.len(), 1);

        drop(conn);
        cleanup(&path);
    }
}
