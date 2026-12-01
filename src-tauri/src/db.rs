use std::path::Path;

use chrono::{Local, NaiveDate, SecondsFormat, Utc};
use rusqlite::{params, Connection, OptionalExtension};

use crate::error::AppError;

pub const DEFAULT_AI_BASE_URL: &str = "https://api.openai.com/v1";
pub const DEFAULT_AI_MODEL: &str = "gpt-4o-mini";

/// Última versión de esquema que entiende esta compilación. Una copia de
/// seguridad con una versión mayor viene de una app más nueva y se rechaza:
/// restaurarla dejaría la base en un estado que este binario no sabe leer.
pub const CURRENT_VERSION: i64 = 5;

pub const PERMISSION_KEYS: [&str; 6] = [
    "pc.system_info",
    "pc.read_files",
    "pc.open_paths",
    "pc.launch_apps",
    "pc.microphone",
    "actions.without_confirmation",
];

pub fn now_iso() -> String {
    Utc::now().to_rfc3339_opts(SecondsFormat::Millis, true)
}

pub fn new_id() -> String {
    uuid::Uuid::new_v4().to_string()
}

pub fn open(path: &Path) -> Result<Connection, AppError> {
    let conn = Connection::open(path)?;
    conn.pragma_update(None, "journal_mode", "WAL")?;
    conn.pragma_update(None, "foreign_keys", "ON")?;
    conn.pragma_update(None, "synchronous", "NORMAL")?;
    migrate(&conn)?;
    log::info!("Base de datos lista (esquema v{})", schema_version(&conn)?);
    Ok(conn)
}

pub fn schema_version(conn: &Connection) -> Result<i64, AppError> {
    Ok(conn.query_row("PRAGMA user_version", [], |row| row.get(0))?)
}

pub(crate) fn migrate(conn: &Connection) -> Result<(), AppError> {
    let version: i64 = conn.query_row("PRAGMA user_version", [], |row| row.get(0))?;

    if version < 1 {
        conn.execute_batch(
            r#"
            BEGIN;

            CREATE TABLE IF NOT EXISTS settings (
                key        TEXT PRIMARY KEY,
                value      TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS tasks (
                id           TEXT PRIMARY KEY,
                title        TEXT NOT NULL,
                notes        TEXT,
                status       TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','done')),
                priority     INTEGER NOT NULL DEFAULT 1,
                due_date     TEXT,
                created_at   TEXT NOT NULL,
                updated_at   TEXT NOT NULL,
                completed_at TEXT
            );
            CREATE INDEX IF NOT EXISTS idx_tasks_status ON tasks(status, priority DESC);

            CREATE TABLE IF NOT EXISTS habits (
                id              TEXT PRIMARY KEY,
                name            TEXT NOT NULL,
                color           TEXT NOT NULL,
                target_per_week INTEGER NOT NULL DEFAULT 7,
                archived        INTEGER NOT NULL DEFAULT 0,
                created_at      TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS habit_logs (
                habit_id   TEXT NOT NULL REFERENCES habits(id) ON DELETE CASCADE,
                day        TEXT NOT NULL,
                created_at TEXT NOT NULL,
                PRIMARY KEY (habit_id, day)
            );

            CREATE TABLE IF NOT EXISTS focus_sessions (
                id               TEXT PRIMARY KEY,
                label            TEXT NOT NULL,
                duration_seconds INTEGER NOT NULL,
                completed        INTEGER NOT NULL DEFAULT 0,
                started_at       TEXT NOT NULL,
                ended_at         TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_focus_started ON focus_sessions(started_at DESC);

            CREATE TABLE IF NOT EXISTS conversations (
                id         TEXT PRIMARY KEY,
                title      TEXT NOT NULL,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS messages (
                id              TEXT PRIMARY KEY,
                conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
                role            TEXT NOT NULL CHECK (role IN ('user','assistant','system')),
                content         TEXT NOT NULL,
                created_at      TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_messages_conversation
                ON messages(conversation_id, created_at);

            CREATE TABLE IF NOT EXISTS memories (
                id         TEXT PRIMARY KEY,
                kind       TEXT NOT NULL DEFAULT 'nota',
                content    TEXT NOT NULL,
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS permissions (
                key        TEXT PRIMARY KEY,
                granted    INTEGER NOT NULL DEFAULT 0,
                updated_at TEXT NOT NULL
            );

            PRAGMA user_version = 1;
            COMMIT;
            "#,
        )?;
    }

    if version < 2 {
        conn.execute_batch(
            r#"
            BEGIN;

            ALTER TABLE memories ADD COLUMN source TEXT NOT NULL DEFAULT 'manual';
            ALTER TABLE memories ADD COLUMN source_ref TEXT;
            ALTER TABLE memories ADD COLUMN status TEXT NOT NULL DEFAULT 'confirmed';
            ALTER TABLE memories ADD COLUMN confidence REAL;
            ALTER TABLE memories ADD COLUMN expires_at TEXT;
            ALTER TABLE memories ADD COLUMN updated_at TEXT NOT NULL DEFAULT '';

            UPDATE memories SET kind = 'fact'
            WHERE kind NOT IN ('preference', 'fact', 'temporary');
            UPDATE memories SET updated_at = created_at WHERE updated_at = '';

            CREATE INDEX IF NOT EXISTS idx_memories_status
                ON memories(status, updated_at DESC);
            CREATE INDEX IF NOT EXISTS idx_memories_expires
                ON memories(expires_at);

            ALTER TABLE tasks ADD COLUMN due_time TEXT;
            ALTER TABLE tasks ADD COLUMN source TEXT NOT NULL DEFAULT 'manual';
            CREATE INDEX IF NOT EXISTS idx_tasks_completed ON tasks(completed_at);

            CREATE INDEX IF NOT EXISTS idx_habit_logs_day ON habit_logs(day);

            PRAGMA user_version = 2;
            COMMIT;
            "#,
        )?;
    }

    if version < 3 {
        conn.execute_batch(
            r#"
            BEGIN;

            -- Una tarea con hora es también un recordatorio. `reminded_at` evita
            -- repetir el aviso y `snoozed_until` guarda el «posponer» sin tocar
            -- la hora original de la tarea.
            ALTER TABLE tasks ADD COLUMN reminded_at TEXT;
            ALTER TABLE tasks ADD COLUMN snoozed_until TEXT;
            CREATE INDEX IF NOT EXISTS idx_tasks_reminder
                ON tasks(status, due_date, due_time);

            PRAGMA user_version = 3;
            COMMIT;
            "#,
        )?;
    }

    if version < 4 {
        conn.execute_batch(
            r#"
            BEGIN;

            -- Índice de búsqueda global. Las columnas UNINDEXED guardan la
            -- referencia; `parent_id` permite limpiar los mensajes cuando se
            -- borra su conversación en cascada.
            CREATE VIRTUAL TABLE IF NOT EXISTS search_fts USING fts5(
                kind UNINDEXED,
                ref_id UNINDEXED,
                parent_id UNINDEXED,
                title,
                body,
                tokenize = 'unicode61 remove_diacritics 2'
            );

            -- Tareas: título y notas.
            CREATE TRIGGER IF NOT EXISTS tasks_search_insert
            AFTER INSERT ON tasks BEGIN
                INSERT INTO search_fts (kind, ref_id, parent_id, title, body)
                VALUES ('task', new.id, '', new.title, coalesce(new.notes, ''));
            END;

            CREATE TRIGGER IF NOT EXISTS tasks_search_update
            AFTER UPDATE OF title, notes ON tasks BEGIN
                DELETE FROM search_fts WHERE kind = 'task' AND ref_id = old.id;
                INSERT INTO search_fts (kind, ref_id, parent_id, title, body)
                VALUES ('task', new.id, '', new.title, coalesce(new.notes, ''));
            END;

            CREATE TRIGGER IF NOT EXISTS tasks_search_delete
            AFTER DELETE ON tasks BEGIN
                DELETE FROM search_fts WHERE kind = 'task' AND ref_id = old.id;
            END;

            -- Hábitos: nombre.
            CREATE TRIGGER IF NOT EXISTS habits_search_insert
            AFTER INSERT ON habits BEGIN
                INSERT INTO search_fts (kind, ref_id, parent_id, title, body)
                VALUES ('habit', new.id, '', new.name, '');
            END;

            CREATE TRIGGER IF NOT EXISTS habits_search_update
            AFTER UPDATE OF name ON habits BEGIN
                DELETE FROM search_fts WHERE kind = 'habit' AND ref_id = old.id;
                INSERT INTO search_fts (kind, ref_id, parent_id, title, body)
                VALUES ('habit', new.id, '', new.name, '');
            END;

            CREATE TRIGGER IF NOT EXISTS habits_search_delete
            AFTER DELETE ON habits BEGIN
                DELETE FROM search_fts WHERE kind = 'habit' AND ref_id = old.id;
            END;

            -- Recuerdos: contenido.
            CREATE TRIGGER IF NOT EXISTS memories_search_insert
            AFTER INSERT ON memories BEGIN
                INSERT INTO search_fts (kind, ref_id, parent_id, title, body)
                VALUES ('memory', new.id, '', new.content, '');
            END;

            CREATE TRIGGER IF NOT EXISTS memories_search_update
            AFTER UPDATE OF content ON memories BEGIN
                DELETE FROM search_fts WHERE kind = 'memory' AND ref_id = old.id;
                INSERT INTO search_fts (kind, ref_id, parent_id, title, body)
                VALUES ('memory', new.id, '', new.content, '');
            END;

            CREATE TRIGGER IF NOT EXISTS memories_search_delete
            AFTER DELETE ON memories BEGIN
                DELETE FROM search_fts WHERE kind = 'memory' AND ref_id = old.id;
            END;

            -- Mensajes: solo el contenido, no el título de la conversación.
            CREATE TRIGGER IF NOT EXISTS messages_search_insert
            AFTER INSERT ON messages BEGIN
                INSERT INTO search_fts (kind, ref_id, parent_id, title, body)
                VALUES ('message', new.id, new.conversation_id, '', new.content);
            END;

            CREATE TRIGGER IF NOT EXISTS messages_search_update
            AFTER UPDATE OF content ON messages BEGIN
                DELETE FROM search_fts WHERE kind = 'message' AND ref_id = old.id;
                INSERT INTO search_fts (kind, ref_id, parent_id, title, body)
                VALUES ('message', new.id, new.conversation_id, '', new.content);
            END;

            CREATE TRIGGER IF NOT EXISTS messages_search_delete
            AFTER DELETE ON messages BEGIN
                DELETE FROM search_fts WHERE kind = 'message' AND ref_id = old.id;
            END;

            -- La cascada de SQLite no siempre dispara los triggers de mensajes;
            -- este los limpia por conversación.
            CREATE TRIGGER IF NOT EXISTS conversations_search_delete
            AFTER DELETE ON conversations BEGIN
                DELETE FROM search_fts WHERE kind = 'message' AND parent_id = old.id;
            END;

            -- Índice inicial de los datos que ya existían.
            INSERT INTO search_fts (kind, ref_id, parent_id, title, body)
            SELECT 'task', id, '', title, coalesce(notes, '') FROM tasks;
            INSERT INTO search_fts (kind, ref_id, parent_id, title, body)
            SELECT 'habit', id, '', name, '' FROM habits;
            INSERT INTO search_fts (kind, ref_id, parent_id, title, body)
            SELECT 'memory', id, '', content, '' FROM memories;
            INSERT INTO search_fts (kind, ref_id, parent_id, title, body)
            SELECT 'message', id, conversation_id, '', content FROM messages;

            PRAGMA user_version = 4;
            COMMIT;
            "#,
        )?;
    }

    if version < CURRENT_VERSION {
        conn.execute_batch(
            r#"
            BEGIN;

            -- Registro local de lo que Drako hizo sobre Windows. Es una tabla
            -- independiente: no toca tareas, hábitos ni mensajes.
            CREATE TABLE IF NOT EXISTS action_log (
                id         TEXT PRIMARY KEY,
                kind       TEXT NOT NULL,
                target     TEXT NOT NULL,
                detail     TEXT,
                result     TEXT NOT NULL CHECK (result IN ('ok','denied','error')),
                created_at TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_action_log_created
                ON action_log(created_at DESC);

            PRAGMA user_version = 5;
            COMMIT;
            "#,
        )?;
    }

    seed_defaults(conn)?;
    Ok(())
}

fn seed_defaults(conn: &Connection) -> Result<(), AppError> {
    let now = now_iso();

    let defaults: [(&str, &str); 13] = [
        ("ai.provider", "none"),
        ("ai.baseUrl", DEFAULT_AI_BASE_URL),
        ("ai.model", DEFAULT_AI_MODEL),
        ("ai.memoryExtraction", "1"),
        ("ui.density", "comfortable"),
        ("app.onboarding", "1"),
        ("island.enabled", "1"),
        ("island.digest.enabled", "1"),
        ("reminders.enabled", "1"),
        ("app.closeBehavior", "keep-island"),
        // La lectura en voz alta siempre empieza apagada y solo habla a petición.
        ("voice.tts.enabled", "0"),
        ("voice.tts.voice", ""),
        ("voice.maxSeconds", "60"),
    ];

    for (key, value) in defaults {
        conn.execute(
            "INSERT INTO settings (key, value, updated_at) VALUES (?1, ?2, ?3)
             ON CONFLICT(key) DO NOTHING",
            params![key, value, now],
        )?;
    }

    for key in PERMISSION_KEYS {
        let granted = if key == "pc.system_info" { 1 } else { 0 };
        conn.execute(
            "INSERT INTO permissions (key, granted, updated_at) VALUES (?1, ?2, ?3)
             ON CONFLICT(key) DO NOTHING",
            params![key, granted, now],
        )?;
    }

    Ok(())
}

pub fn get_setting(conn: &Connection, key: &str) -> Result<Option<String>, AppError> {
    let value = conn
        .query_row(
            "SELECT value FROM settings WHERE key = ?1",
            params![key],
            |row| row.get::<_, String>(0),
        )
        .optional()?;
    Ok(value)
}

pub fn set_setting(conn: &Connection, key: &str, value: &str) -> Result<(), AppError> {
    conn.execute(
        "INSERT INTO settings (key, value, updated_at) VALUES (?1, ?2, ?3)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
        params![key, value, now_iso()],
    )?;
    Ok(())
}

pub fn is_granted(conn: &Connection, key: &str) -> Result<bool, AppError> {
    let granted = conn
        .query_row(
            "SELECT granted FROM permissions WHERE key = ?1",
            params![key],
            |row| row.get::<_, i64>(0),
        )
        .optional()?
        .unwrap_or(0);
    Ok(granted != 0)
}

pub fn require_permission(conn: &Connection, key: &str) -> Result<(), AppError> {
    if is_granted(conn, key)? {
        Ok(())
    } else {
        Err(AppError::permission_denied(format!(
            "El permiso «{key}» está desactivado. Actívalo en Ajustes → Permisos."
        )))
    }
}

pub fn today_local() -> NaiveDate {
    Local::now().date_naive()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn crea_esquema_y_valores_por_defecto() {
        let path = std::env::temp_dir().join(format!("drako-test-{}.db", new_id()));
        let conn = open(&path).expect("la base de datos debe abrirse");

        let version: i64 = conn
            .query_row("PRAGMA user_version", [], |row| row.get(0))
            .expect("user_version");
        assert_eq!(version, CURRENT_VERSION);

        assert!(is_granted(&conn, "pc.system_info").expect("permiso"));
        assert!(!is_granted(&conn, "pc.read_files").expect("permiso"));
        assert!(!is_granted(&conn, "pc.microphone").expect("permiso"));
        assert_eq!(
            get_setting(&conn, "ai.provider")
                .expect("ajuste")
                .as_deref(),
            Some("none")
        );

        set_setting(&conn, "ui.density", "compact").expect("escritura");
        assert_eq!(
            get_setting(&conn, "ui.density")
                .expect("lectura")
                .as_deref(),
            Some("compact")
        );

        drop(conn);
        for suffix in ["", "-wal", "-shm"] {
            let _ = std::fs::remove_file(format!("{}{}", path.display(), suffix));
        }
    }

    #[test]
    fn rechaza_permiso_no_concedido() {
        let path = std::env::temp_dir().join(format!("drako-test-{}.db", new_id()));
        let conn = open(&path).expect("la base de datos debe abrirse");
        let result = require_permission(&conn, "pc.read_files");
        assert!(result.is_err());
        assert_eq!(result.unwrap_err().code, "PERMISSION_DENIED");
        drop(conn);
        for suffix in ["", "-wal", "-shm"] {
            let _ = std::fs::remove_file(format!("{}{}", path.display(), suffix));
        }
    }
}
