use serde::Serialize;
use std::fmt;

/// Error de aplicación con código estable para que la UI pueda reaccionar
/// (por ejemplo `NO_PROVIDER`) y un mensaje ya en español.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppError {
    pub code: String,
    pub message: String,
}

impl AppError {
    pub fn new(code: impl Into<String>, message: impl Into<String>) -> Self {
        Self {
            code: code.into(),
            message: message.into(),
        }
    }

    pub fn db(context: impl fmt::Display) -> Self {
        Self::new(
            "DB_ERROR",
            format!("No se pudo acceder a la base de datos local: {context}"),
        )
    }

    pub fn not_found(what: &str) -> Self {
        Self::new("NOT_FOUND", format!("No se encontró: {what}"))
    }

    pub fn permission_denied(message: impl Into<String>) -> Self {
        Self::new("PERMISSION_DENIED", message)
    }

    pub fn invalid(message: impl Into<String>) -> Self {
        Self::new("INVALID_INPUT", message)
    }
}

impl fmt::Display for AppError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "[{}] {}", self.code, self.message)
    }
}

impl std::error::Error for AppError {}

impl From<rusqlite::Error> for AppError {
    fn from(value: rusqlite::Error) -> Self {
        AppError::db(value)
    }
}

impl From<serde_json::Error> for AppError {
    fn from(value: serde_json::Error) -> Self {
        AppError::new("SERIALIZATION", format!("Respuesta ilegible: {value}"))
    }
}

impl From<std::io::Error> for AppError {
    fn from(value: std::io::Error) -> Self {
        AppError::new("IO_ERROR", format!("Error de entrada/salida: {value}"))
    }
}
