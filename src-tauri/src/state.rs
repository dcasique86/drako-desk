use std::sync::Mutex;

use rusqlite::Connection;

/// Estado compartido gestionado por Tauri. La conexión vive detrás de un
/// `Mutex` porque `rusqlite::Connection` no es `Sync`.
pub struct AppState {
    pub db: Mutex<Connection>,
    pub db_path: String,
    pub data_dir: String,
}

impl AppState {
    pub fn new(conn: Connection, db_path: String, data_dir: String) -> Self {
        Self {
            db: Mutex::new(conn),
            db_path,
            data_dir,
        }
    }

    pub fn conn(&self) -> Result<std::sync::MutexGuard<'_, Connection>, crate::error::AppError> {
        self.db
            .lock()
            .map_err(|_| crate::error::AppError::new("DB_LOCK", "La base de datos está bloqueada."))
    }
}
