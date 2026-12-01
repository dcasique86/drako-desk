//! Diagnóstico local, rotativo y sin contenido privado.
//!
//! La regla es simple: aquí solo se escriben **códigos, estados y nombres de
//! archivo**, nunca títulos de tareas, mensajes de chat, recuerdos, rutas
//! completas del perfil ni claves de API. Los errores del proveedor se
//! registran por código (`AI_TIMEOUT`, `RATE_LIMITED`…) y no por cuerpo.
//!
//! Los archivos viven en la carpeta de logs de la app
//! (`%LOCALAPPDATA%\com.drako.desk\logs` en Windows). El archivo activo rota a
//! los 2 MB y se conservan los cinco anteriores.

use std::fs::{self, File, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use log::{Level, LevelFilter, Log, Metadata, Record};

const MAX_FILE_BYTES: u64 = 2 * 1024 * 1024;
const KEEP_FILES: usize = 5;
const ACTIVE_FILE: &str = "drako.log";

struct FileLogger {
    dir: PathBuf,
    file: Mutex<Option<File>>,
}

impl FileLogger {
    fn write_line(&self, line: &str) {
        let Ok(mut guard) = self.file.lock() else {
            return;
        };

        if guard.is_none() {
            *guard = open_active(&self.dir).ok();
        }

        let Some(file) = guard.as_mut() else {
            return;
        };

        if file.write_all(line.as_bytes()).is_err() || file.flush().is_err() {
            *guard = None;
            return;
        }

        let size = file.metadata().map(|meta| meta.len()).unwrap_or(0);
        if size >= MAX_FILE_BYTES {
            // Cerrar primero: en Windows no se puede renombrar un archivo abierto.
            *guard = None;
            rotate(&self.dir);
        }
    }
}

impl Log for FileLogger {
    fn enabled(&self, metadata: &Metadata) -> bool {
        metadata.level() <= Level::Info
    }

    fn log(&self, record: &Record) {
        if !self.enabled(record.metadata()) {
            return;
        }

        // `target` es el módulo de Rust (p. ej. `drako_desk_lib::backup`), no
        // datos del usuario. El mensaje lo escribe quien llama, ya saneado.
        let line = format!(
            "{} {:<5} {}: {}\n",
            chrono::Local::now().format("%Y-%m-%d %H:%M:%S%.3f"),
            record.level(),
            record.target(),
            record.args()
        );
        self.write_line(&line);
    }

    fn flush(&self) {}
}

fn open_active(dir: &Path) -> std::io::Result<File> {
    fs::create_dir_all(dir)?;
    OpenOptions::new()
        .create(true)
        .append(true)
        .open(dir.join(ACTIVE_FILE))
}

/// Desplaza `drako.log` → `drako.1.log` → … → `drako.5.log`. En Windows hay
/// que borrar el destino antes de renombrar.
fn rotate(dir: &Path) {
    for index in (1..KEEP_FILES).rev() {
        let from = dir.join(format!("drako.{index}.log"));
        let to = dir.join(format!("drako.{}.log", index + 1));
        let _ = fs::remove_file(&to);
        let _ = fs::rename(&from, &to);
    }

    let current = dir.join(ACTIVE_FILE);
    let first = dir.join("drako.1.log");
    let _ = fs::remove_file(&first);
    let _ = fs::rename(&current, &first);
}

/// Instala el logger global una sola vez. Si ya había uno (por ejemplo en una
/// prueba), no se toca: el primero gana y la app sigue funcionando.
pub fn init(dir: &Path) {
    let logger = FileLogger {
        dir: dir.to_path_buf(),
        file: Mutex::new(None),
    };

    if log::set_boxed_logger(Box::new(logger)).is_ok() {
        log::set_max_level(LevelFilter::Info);
    }
}
