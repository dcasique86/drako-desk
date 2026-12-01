use tauri::{AppHandle, State};

use crate::error::AppError;
use crate::state::AppState;
use crate::voice::{self, Transcription, Voice, VoiceStatus};

#[tauri::command]
pub fn voice_status(state: State<'_, AppState>) -> VoiceStatus {
    voice::status(&state)
}

/// Primer clic: empieza a grabar. Segundo clic: `voice_stop`.
#[tauri::command]
pub fn voice_start(app: AppHandle) -> Result<VoiceStatus, AppError> {
    voice::start(&app).inspect_err(|err| log::warn!("Dictado: {}", err.code))
}

#[tauri::command]
pub async fn voice_stop(app: AppHandle) -> Result<VoiceStatus, AppError> {
    voice::stop(&app)
        .await
        .inspect_err(|err| log::warn!("Dictado: {}", err.code))
}

/// Descarta la grabación o el clip pendiente sin transcribirlo.
#[tauri::command]
pub fn voice_cancel(app: AppHandle) -> Result<VoiceStatus, AppError> {
    voice::cancel(&app)
}

#[tauri::command]
pub async fn voice_transcribe(app: AppHandle) -> Result<Transcription, AppError> {
    voice::transcribe(&app)
        .await
        .inspect_err(|err| log::warn!("Transcripción: {}", err.code))
}

#[tauri::command]
pub fn voice_speak(app: AppHandle, text: String) -> Result<(), AppError> {
    voice::speak(&app, &text).inspect_err(|err| log::warn!("Lectura en voz alta: {}", err.code))
}

#[tauri::command]
pub fn voice_stop_speaking(app: AppHandle) -> Result<(), AppError> {
    voice::stop_speaking(&app).inspect_err(|err| log::warn!("Lectura en voz alta: {}", err.code))
}

#[tauri::command]
pub fn voice_voices() -> Result<Vec<Voice>, AppError> {
    voice::list_voices()
}
