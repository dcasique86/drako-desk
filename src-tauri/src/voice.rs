//! Dictado por voz (STT) y lectura en voz alta (TTS).
//!
//! Reglas de privacidad que este módulo hace cumplir:
//! - El micrófono solo se abre cuando el usuario pulsa el botón. Nunca al
//!   arrancar la aplicación.
//! - El audio vive únicamente en memoria. Se descarta al transcribirlo, al
//!   cancelar, al fallar el proveedor tras reintentar o al cerrar la app.
//!   Nunca se escribe en disco.
//! - STT y TTS son independientes: un fallo de uno no afecta al otro.
//!
//! La captura se ejecuta en un hilo propio que posee el stream de `cpal`
//! (el stream no es `Send`). El resto de la aplicación solo ve un estado
//! protegido por `Mutex`, de modo que jamás puede haber dos grabaciones.

use std::io::{Read, Write};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, Receiver, Sender, TryRecvError};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use chrono::{DateTime, NaiveDate, Utc};
use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use cpal::{Sample, SampleFormat, SizedSample};
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};

use crate::ai;
use crate::db;
use crate::error::AppError;
use crate::state::AppState;

/// Frecuencia a la que se entrega el audio al proveedor: suficiente para voz
/// y mucho más ligera que los 48 kHz del dispositivo.
pub const TARGET_RATE: u32 = 16_000;
pub const MIN_SECONDS: u32 = 5;
pub const MAX_SECONDS: u32 = 60;
pub const TRANSCRIPTIONS_PER_HOUR: u32 = 20;
pub const TRANSCRIPTIONS_PER_DAY: u32 = 100;

/// Recorte de seguridad para no enviar respuestas kilométricas a SAPI.
const TTS_MAX_CHARS: usize = 6_000;
const LEVEL_INTERVAL: Duration = Duration::from_millis(80);
const STOP_TIMEOUT: Duration = Duration::from_secs(5);
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Phase {
    Idle,
    Recording,
    Processing,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VoiceStatus {
    /// `idle`, `recording` o `processing`.
    pub phase: &'static str,
    pub elapsed_ms: u64,
    pub max_seconds: u32,
    /// Hay un clip en memoria pendiente de transcribir o reintentar.
    pub has_clip: bool,
    pub session: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Transcription {
    pub text: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Voice {
    pub name: String,
    pub culture: String,
    pub gender: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct VoiceLevel {
    session: u64,
    level: f32,
    elapsed_ms: u64,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct VoiceStopped {
    session: u64,
    reason: &'static str,
    status: VoiceStatus,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct VoiceFailure {
    session: u64,
    code: String,
    message: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct SpeechEnded {
    generation: u64,
    error: Option<String>,
}

/// Presupuesto best-effort del dictado. Evita que un bucle de clics dispare
/// decenas de peticiones de audio al proveedor.
struct TranscribeBudget {
    hour_window: DateTime<Utc>,
    hour_count: u32,
    day: NaiveDate,
    day_count: u32,
}

impl TranscribeBudget {
    fn new(now: DateTime<Utc>) -> Self {
        Self {
            hour_window: now,
            hour_count: 0,
            day: now.date_naive(),
            day_count: 0,
        }
    }

    fn try_acquire(&mut self, now: DateTime<Utc>) -> bool {
        if now - self.hour_window >= chrono::Duration::hours(1) {
            self.hour_window = now;
            self.hour_count = 0;
        }
        if now.date_naive() != self.day {
            self.day = now.date_naive();
            self.day_count = 0;
        }
        if self.hour_count >= TRANSCRIPTIONS_PER_HOUR
            || self.day_count >= TRANSCRIPTIONS_PER_DAY
        {
            return false;
        }
        self.hour_count += 1;
        self.day_count += 1;
        true
    }
}

struct VoiceInner {
    phase: Phase,
    session: u64,
    started_at: Option<Instant>,
    max_seconds: u32,
    /// WAV mono 16 kHz listo para enviar. Solo en memoria.
    clip: Option<Vec<u8>>,
    stop: Option<Sender<()>>,
    done: Option<Receiver<()>>,
    cancel: Option<Arc<AtomicBool>>,
    budget: TranscribeBudget,
}

/// Estado compartido del dictado. Una sola sesión a la vez: `begin` rechaza
/// cualquier intento mientras haya una grabación o una transcripción.
pub struct VoiceState {
    inner: Mutex<VoiceInner>,
}

/// Extremos que el hilo de captura necesita para controlar su sesión.
#[derive(Debug)]
struct Session {
    id: u64,
    max_seconds: u32,
    stop: Receiver<()>,
    cancel: Arc<AtomicBool>,
    /// Al soltarlo se desbloquea a quien espere el final de la grabación.
    #[allow(dead_code)]
    done: Sender<()>,
}

impl VoiceState {
    pub fn new() -> Self {
        Self {
            inner: Mutex::new(VoiceInner {
                phase: Phase::Idle,
                session: 0,
                started_at: None,
                max_seconds: MAX_SECONDS,
                clip: None,
                stop: None,
                done: None,
                cancel: None,
                budget: TranscribeBudget::new(Utc::now()),
            }),
        }
    }

    fn lock(&self) -> Result<MutexGuard<'_, VoiceInner>, AppError> {
        self.inner
            .lock()
            .map_err(|_| AppError::new("VOICE_LOCK", "El dictado está bloqueado."))
    }

    pub fn status(&self) -> VoiceStatus {
        let Ok(inner) = self.inner.lock() else {
            return VoiceStatus {
                phase: "idle",
                elapsed_ms: 0,
                max_seconds: MAX_SECONDS,
                has_clip: false,
                session: 0,
            };
        };
        inner.status()
    }

    fn begin(&self, max_seconds: u32) -> Result<Session, AppError> {
        let mut inner = self.lock()?;
        if inner.phase != Phase::Idle {
            return Err(AppError::new(
                "VOICE_BUSY",
                "Ya hay una grabación en curso. Termínala o cancélala antes de empezar otra.",
            ));
        }

        let (stop_tx, stop_rx) = mpsc::channel::<()>();
        let (done_tx, done_rx) = mpsc::channel::<()>();
        let cancel = Arc::new(AtomicBool::new(false));

        inner.session += 1;
        inner.phase = Phase::Recording;
        inner.started_at = Some(Instant::now());
        inner.max_seconds = max_seconds;
        inner.clip = None;
        inner.stop = Some(stop_tx);
        inner.done = Some(done_rx);
        inner.cancel = Some(cancel.clone());

        Ok(Session {
            id: inner.session,
            max_seconds,
            stop: stop_rx,
            cancel,
            done: done_tx,
        })
    }

    fn request_stop(&self) -> Result<Option<Receiver<()>>, AppError> {
        let mut inner = self.lock()?;
        match inner.phase {
            Phase::Recording => {
                if let Some(stop) = inner.stop.take() {
                    let _ = stop.send(());
                }
                inner.phase = Phase::Processing;
                Ok(inner.done.take())
            }
            // Una parada automática ya dejó el clip listo: es idempotente.
            Phase::Processing => Ok(None),
            Phase::Idle => Err(AppError::new(
                "VOICE_NOT_RECORDING",
                "No hay ninguna grabación en curso.",
            )),
        }
    }

    fn cancel(&self) -> Result<VoiceStatus, AppError> {
        let mut inner = self.lock()?;
        match inner.phase {
            Phase::Recording => {
                if let Some(cancel) = inner.cancel.take() {
                    cancel.store(true, Ordering::SeqCst);
                }
                if let Some(stop) = inner.stop.take() {
                    let _ = stop.send(());
                }
                inner.phase = Phase::Idle;
                // Invalida cualquier resultado que el hilo intente guardar.
                inner.session += 1;
            }
            Phase::Processing => {
                inner.clip = None;
                inner.phase = Phase::Idle;
                inner.session += 1;
            }
            Phase::Idle => {
                inner.clip = None;
            }
        }
        inner.started_at = None;
        Ok(inner.status())
    }

    /// Guarda el WAV al terminar la captura. Devuelve `false` si la sesión
    /// fue cancelada o reemplazada mientras tanto.
    fn finish_clip(&self, session: u64, wav: Vec<u8>) -> bool {
        let Ok(mut inner) = self.inner.lock() else {
            return false;
        };
        if inner.session != session || inner.phase == Phase::Idle {
            return false;
        }
        inner.clip = Some(wav);
        inner.phase = Phase::Processing;
        inner.started_at = None;
        true
    }

    fn finish_without_clip(&self, session: u64) {
        if let Ok(mut inner) = self.inner.lock() {
            if inner.session == session {
                inner.phase = Phase::Idle;
                inner.clip = None;
                inner.started_at = None;
            }
        }
    }

    fn take_clip(&self) -> Result<(u64, Vec<u8>), AppError> {
        let mut inner = self.lock()?;
        if inner.phase == Phase::Recording {
            return Err(AppError::new(
                "VOICE_BUSY",
                "Detén la grabación antes de transcribir.",
            ));
        }
        let wav = inner.clip.take().ok_or_else(|| {
            AppError::new(
                "VOICE_NO_AUDIO",
                "No hay audio pendiente de transcribir.",
            )
        })?;
        inner.phase = Phase::Processing;
        Ok((inner.session, wav))
    }

    /// Devuelve el clip a memoria si la transcripción falló y la sesión
    /// sigue siendo la misma. Así nunca se pierde una grabación por un
    /// fallo de red.
    fn restore_clip(&self, session: u64, wav: Vec<u8>) {
        if let Ok(mut inner) = self.inner.lock() {
            if inner.session == session && inner.phase == Phase::Processing {
                inner.clip = Some(wav);
                inner.phase = Phase::Idle;
            }
        }
    }

    fn finish_transcription(&self, session: u64) {
        if let Ok(mut inner) = self.inner.lock() {
            if inner.session == session {
                inner.phase = Phase::Idle;
                inner.clip = None;
                inner.started_at = None;
            }
        }
    }

    fn try_budget(&self, now: DateTime<Utc>) -> bool {
        match self.inner.lock() {
            Ok(mut inner) => inner.budget.try_acquire(now),
            Err(_) => false,
        }
    }
}

impl VoiceInner {
    fn status(&self) -> VoiceStatus {
        VoiceStatus {
            phase: match self.phase {
                Phase::Idle => "idle",
                Phase::Recording => "recording",
                Phase::Processing => "processing",
            },
            elapsed_ms: self
                .started_at
                .map(|start| start.elapsed().as_millis() as u64)
                .unwrap_or(0),
            max_seconds: self.max_seconds,
            has_clip: self.clip.is_some(),
            session: self.session,
        }
    }
}

/* ------------------------------------------------------------------ */
/* Dictado                                                            */
/* ------------------------------------------------------------------ */

pub fn clamp_max_seconds(value: u32) -> u32 {
    value.clamp(MIN_SECONDS, MAX_SECONDS)
}

pub fn status(state: &AppState) -> VoiceStatus {
    state.voice.status()
}

/// Abre el micrófono y empieza a grabar. Exige el permiso explícito
/// `pc.microphone` y un proveedor configurado: sin ellos no tiene sentido
/// encender el micrófono.
pub fn start(app: &AppHandle) -> Result<VoiceStatus, AppError> {
    let state = app.state::<AppState>();

    let (max_seconds, provider, model) = {
        let conn = state.conn()?;
        db::require_permission(&conn, "pc.microphone")?;
        let max_seconds = db::get_setting(&conn, "voice.maxSeconds")?
            .and_then(|value| value.parse::<u32>().ok())
            .map(clamp_max_seconds)
            .unwrap_or(MAX_SECONDS);
        let provider = db::get_setting(&conn, "ai.provider")?.unwrap_or_else(|| "none".to_string());
        let model = db::get_setting(&conn, "ai.model")?.unwrap_or_default();
        (max_seconds, provider, model)
    };

    if provider == "none" || model.trim().is_empty() {
        return Err(AppError::new(
            "NO_PROVIDER",
            "El dictado necesita un proveedor de IA configurado. Ve a Ajustes → Inteligencia artificial.",
        ));
    }
    // Falla antes de encender el micrófono si la clave no está disponible.
    ai::get_key(&provider)?;

    // Comprobación barata del dispositivo: el error se muestra antes de
    // crear la sesión, sin dejar la interfaz en un estado falso.
    let host = cpal::default_host();
    if host.default_input_device().is_none() {
        return Err(AppError::new(
            "NO_MICROPHONE",
            "No se encontró ningún micrófono. Conecta uno y vuelve a intentarlo.",
        ));
    }

    let session = state.voice.begin(max_seconds)?;
    let handle = app.clone();
    std::thread::spawn(move || record(handle, session));

    Ok(state.voice.status())
}

/// Detiene la grabación y espera a que el hilo entregue el clip. La espera
/// real es de milisegundos, pero no se hace en el hilo principal.
pub async fn stop(app: &AppHandle) -> Result<VoiceStatus, AppError> {
    let state = app.state::<AppState>();
    let done = state.voice.request_stop()?;

    if let Some(done) = done {
        let _ = tauri::async_runtime::spawn_blocking(move || done.recv_timeout(STOP_TIMEOUT)).await;
    }

    Ok(state.voice.status())
}

pub fn cancel(app: &AppHandle) -> Result<VoiceStatus, AppError> {
    app.state::<AppState>().voice.cancel()
}

/// Transcribe el clip pendiente con el mismo modelo del chat. Si el
/// proveedor falla, el clip se conserva en memoria para reintentar.
pub async fn transcribe(app: &AppHandle) -> Result<Transcription, AppError> {
    let state = app.state::<AppState>();
    let (session, wav) = state.voice.take_clip()?;

    let prepared = {
        let conn = state.conn()?;
        let provider = db::get_setting(&conn, "ai.provider")?.unwrap_or_else(|| "none".to_string());
        let model = db::get_setting(&conn, "ai.model")?.unwrap_or_default();
        let base_url = db::get_setting(&conn, "ai.baseUrl")?
            .unwrap_or_else(|| db::DEFAULT_AI_BASE_URL.to_string());
        drop(conn);

        if provider == "none" || model.trim().is_empty() {
            Err(AppError::new(
                "NO_PROVIDER",
                "El dictado necesita un proveedor de IA configurado. Ve a Ajustes → Inteligencia artificial.",
            ))
        } else {
            ai::get_key(&provider).map(|key| (model, base_url, key))
        }
    };

    let (model, base_url, api_key) = match prepared {
        Ok(prepared) => prepared,
        Err(err) => {
            state.voice.restore_clip(session, wav);
            return Err(err);
        }
    };

    if !state.voice.try_budget(Utc::now()) {
        state.voice.restore_clip(session, wav);
        return Err(AppError::new(
            "VOICE_LIMIT",
            "Alcanzaste el límite de dictados (20 por hora, 100 al día). El audio sigue en memoria por si quieres reintentarlo más tarde.",
        ));
    }

    let result = ai::transcribe_audio(ai::AudioRequest {
        model,
        base_url,
        api_key,
        wav: &wav,
        timeout_secs: 90,
    })
    .await;

    match result {
        Ok(text) => {
            // El clip se consume aquí: al salir del ámbito se libera.
            drop(wav);
            state.voice.finish_transcription(session);
            Ok(Transcription { text })
        }
        Err(err) => {
            state.voice.restore_clip(session, wav);
            Err(err)
        }
    }
}

fn record(app: AppHandle, session: Session) {
    let state = app.state::<AppState>();
    let outcome = capture(&app, &session);

    match outcome {
        Ok(captured) => {
            if session.cancel.load(Ordering::SeqCst) {
                state.voice.finish_without_clip(session.id);
                emit_stopped(&app, session.id, "cancelled", state.voice.status());
            } else if captured.samples.is_empty() {
                let err = AppError::new(
                    "VOICE_EMPTY",
                    "No se captó audio. Revisa que el micrófono no esté silenciado.",
                );
                state.voice.finish_without_clip(session.id);
                emit_failure(&app, session.id, &err);
                emit_stopped(&app, session.id, "error", state.voice.status());
            } else {
                let pcm = resample(&captured.samples, captured.source_rate, TARGET_RATE);
                let wav = encode_wav(&to_i16(&pcm), TARGET_RATE);
                let applied = state.voice.finish_clip(session.id, wav);
                if applied {
                    emit_stopped(&app, session.id, captured.reason, state.voice.status());
                }
            }
        }
        Err(err) => {
            state.voice.finish_without_clip(session.id);
            emit_failure(&app, session.id, &err);
            emit_stopped(&app, session.id, "error", state.voice.status());
        }
    }
}

struct Captured {
    samples: Vec<f32>,
    source_rate: u32,
    reason: &'static str,
}

fn capture(app: &AppHandle, session: &Session) -> Result<Captured, AppError> {
    let host = cpal::default_host();
    let device = host.default_input_device().ok_or_else(|| {
        AppError::new(
            "NO_MICROPHONE",
            "No se encontró ningún micrófono. Conecta uno y vuelve a intentarlo.",
        )
    })?;

    let supported = device.default_input_config().map_err(|err| {
        AppError::new(
            "MIC_UNAVAILABLE",
            format!("No se pudo abrir el micrófono: {err}"),
        )
    })?;

    let config: cpal::StreamConfig = supported.clone().into();
    let channels = config.channels.max(1) as usize;
    let source_rate = config.sample_rate;
    let format = supported.sample_format();

    let (tx, rx) = mpsc::channel::<Vec<f32>>();
    let stream_error = Arc::new(Mutex::new(None::<String>));
    let error_slot = Arc::clone(&stream_error);

    let stream = match format {
        SampleFormat::F32 => build_stream::<f32>(&device, &config, channels, tx, error_slot),
        SampleFormat::I16 => build_stream::<i16>(&device, &config, channels, tx, error_slot),
        SampleFormat::U16 => build_stream::<u16>(&device, &config, channels, tx, error_slot),
        SampleFormat::I32 => build_stream::<i32>(&device, &config, channels, tx, error_slot),
        SampleFormat::U32 => build_stream::<u32>(&device, &config, channels, tx, error_slot),
        SampleFormat::I8 => build_stream::<i8>(&device, &config, channels, tx, error_slot),
        SampleFormat::U8 => build_stream::<u8>(&device, &config, channels, tx, error_slot),
        SampleFormat::I64 => build_stream::<i64>(&device, &config, channels, tx, error_slot),
        SampleFormat::U64 => build_stream::<u64>(&device, &config, channels, tx, error_slot),
        SampleFormat::F64 => build_stream::<f64>(&device, &config, channels, tx, error_slot),
        other => {
            return Err(AppError::new(
                "MIC_FORMAT",
                format!("El micrófono usa un formato de audio no soportado ({other:?})."),
            ))
        }
    }?;

    stream.play().map_err(|err| {
        AppError::new(
            "MIC_UNAVAILABLE",
            format!("No se pudo iniciar la captura: {err}"),
        )
    })?;

    let started = Instant::now();
    let max_seconds = session.max_seconds;
    let max_samples = (max_seconds as u64 * source_rate as u64) as usize;
    let mut samples: Vec<f32> = Vec::new();
    let mut reason = "manual";
    let mut last_level = Instant::now() - LEVEL_INTERVAL;

    loop {
        match session.stop.try_recv() {
            Ok(()) | Err(TryRecvError::Disconnected) => break,
            Err(TryRecvError::Empty) => {}
        }

        if session.cancel.load(Ordering::SeqCst) {
            break;
        }

        match rx.recv_timeout(Duration::from_millis(50)) {
            Ok(chunk) => {
                if last_level.elapsed() >= LEVEL_INTERVAL {
                    let level = normalized_level(&chunk);
                    let _ = app.emit(
                        "voice://level",
                        VoiceLevel {
                            session: session.id,
                            level,
                            elapsed_ms: started.elapsed().as_millis() as u64,
                        },
                    );
                    last_level = Instant::now();
                }
                samples.extend_from_slice(&chunk);
            }
            Err(mpsc::RecvTimeoutError::Timeout) => {}
            Err(mpsc::RecvTimeoutError::Disconnected) => break,
        }

        if started.elapsed() >= Duration::from_secs(max_seconds as u64)
            || samples.len() >= max_samples
        {
            reason = "timeout";
            break;
        }
    }

    // Soltar el stream cierra el micrófono de inmediato.
    drop(stream);

    if let Ok(slot) = stream_error.lock() {
        if let Some(message) = slot.as_ref() {
            return Err(AppError::new(
                "MIC_ERROR",
                format!("El micrófono dejó de responder: {message}"),
            ));
        }
    }

    // Menos de 250 ms no da para una palabra y gasta una petición.
    if !session.cancel.load(Ordering::SeqCst) && samples.len() < (source_rate as usize / 4) {
        return Err(AppError::new(
            "VOICE_TOO_SHORT",
            "La grabación fue demasiado corta. Mantén pulsado un poco más.",
        ));
    }

    Ok(Captured {
        samples,
        source_rate,
        reason,
    })
}

fn build_stream<T>(
    device: &cpal::Device,
    config: &cpal::StreamConfig,
    channels: usize,
    tx: Sender<Vec<f32>>,
    error_slot: Arc<Mutex<Option<String>>>,
) -> Result<cpal::Stream, AppError>
where
    T: SizedSample + Sample,
    f32: cpal::FromSample<T>,
{
    device
        .build_input_stream(
            config,
            move |data: &[T], _: &cpal::InputCallbackInfo| {
                let mut mono = Vec::with_capacity(data.len() / channels);
                for frame in data.chunks(channels) {
                    let sum: f32 = frame.iter().map(|sample| f32::from_sample(*sample)).sum();
                    mono.push(sum / frame.len() as f32);
                }
                let _ = tx.send(mono);
            },
            move |err| {
                if let Ok(mut slot) = error_slot.lock() {
                    *slot = Some(err.to_string());
                }
            },
            None,
        )
        .map_err(|err| {
            AppError::new(
                "MIC_UNAVAILABLE",
                format!("No se pudo abrir el micrófono: {err}"),
            )
        })
}

fn normalized_level(chunk: &[f32]) -> f32 {
    if chunk.is_empty() {
        return 0.0;
    }
    let energy: f64 = chunk.iter().map(|sample| (*sample as f64).powi(2)).sum();
    let rms = (energy / chunk.len() as f64).sqrt();
    ((rms * 8.0).sqrt()).min(1.0) as f32
}

fn to_i16(samples: &[f32]) -> Vec<i16> {
    samples
        .iter()
        .map(|sample| (sample.clamp(-1.0, 1.0) * i16::MAX as f32).round() as i16)
        .collect()
}

/// Remuestreo a la frecuencia del proveedor. Con factores enteros (48→16 kHz)
/// promedia bloques, que además evita alias; si no, interpola linealmente.
fn resample(input: &[f32], from: u32, to: u32) -> Vec<f32> {
    if input.is_empty() || from == 0 || to == 0 || from == to {
        return input.to_vec();
    }

    if from % to == 0 {
        let factor = (from / to) as usize;
        return input
            .chunks(factor)
            .map(|chunk| chunk.iter().sum::<f32>() / chunk.len() as f32)
            .collect();
    }

    let ratio = from as f64 / to as f64;
    let out_len = (input.len() as f64 / ratio).floor() as usize;
    let mut out = Vec::with_capacity(out_len);
    for index in 0..out_len {
        let position = index as f64 * ratio;
        let base = position.floor() as usize;
        let fraction = (position - base as f64) as f32;
        let a = input[base.min(input.len() - 1)];
        let b = input[(base + 1).min(input.len() - 1)];
        out.push(a + (b - a) * fraction);
    }
    out
}

/// WAV PCM 16 bits, mono, con la frecuencia indicada. Se construye a mano
/// para no añadir una dependencia de codificación.
fn encode_wav(pcm: &[i16], sample_rate: u32) -> Vec<u8> {
    let data_len = (pcm.len() * 2) as u32;
    let mut out = Vec::with_capacity(44 + data_len as usize);

    out.extend_from_slice(b"RIFF");
    out.extend_from_slice(&(36 + data_len).to_le_bytes());
    out.extend_from_slice(b"WAVEfmt ");
    out.extend_from_slice(&16u32.to_le_bytes());
    out.extend_from_slice(&1u16.to_le_bytes()); // PCM
    out.extend_from_slice(&1u16.to_le_bytes()); // mono
    out.extend_from_slice(&sample_rate.to_le_bytes());
    out.extend_from_slice(&(sample_rate * 2).to_le_bytes());
    out.extend_from_slice(&2u16.to_le_bytes());
    out.extend_from_slice(&16u16.to_le_bytes());
    out.extend_from_slice(b"data");
    out.extend_from_slice(&data_len.to_le_bytes());

    for sample in pcm {
        out.extend_from_slice(&sample.to_le_bytes());
    }
    out
}

fn emit_stopped(app: &AppHandle, session: u64, reason: &'static str, status: VoiceStatus) {
    let _ = app.emit(
        "voice://stopped",
        VoiceStopped {
            session,
            reason,
            status,
        },
    );
}

fn emit_failure(app: &AppHandle, session: u64, err: &AppError) {
    let _ = app.emit(
        "voice://error",
        VoiceFailure {
            session,
            code: err.code.clone(),
            message: err.message.clone(),
        },
    );
}

/* ------------------------------------------------------------------ */
/* Lectura en voz alta (TTS)                                          */
/* ------------------------------------------------------------------ */

struct TtsInner {
    generation: u64,
    /// `Some` mientras hay una lectura activa; la bandera la detiene.
    cancel: Option<Arc<AtomicBool>>,
}

/// Estado del TTS, completamente separado del dictado. Un fallo al leer una
/// respuesta nunca toca el estado del micrófono y viceversa.
pub struct TtsState {
    inner: Mutex<TtsInner>,
}

impl TtsState {
    pub fn new() -> Self {
        Self {
            inner: Mutex::new(TtsInner {
                generation: 0,
                cancel: None,
            }),
        }
    }

}

/// Lee un texto con SAPI a través de un PowerShell oculto. El texto viaja por
/// la entrada estándar: no se escribe en disco ni se expone en la línea de
/// comandos. Solo se reproduce si el interruptor global está activo.
pub fn speak(app: &AppHandle, text: &str) -> Result<(), AppError> {
    let text = text.trim();
    if text.is_empty() {
        return Err(AppError::invalid("No hay texto para leer."));
    }

    let voice = {
        let state = app.state::<AppState>();
        let conn = state.conn()?;
        let enabled = db::get_setting(&conn, "voice.tts.enabled")?
            .map(|value| value != "0")
            .unwrap_or(false);
        if !enabled {
            return Err(AppError::new(
                "TTS_DISABLED",
                "La lectura en voz alta está desactivada. Actívala en Ajustes → Voz.",
            ));
        }
        db::get_setting(&conn, "voice.tts.voice")?.unwrap_or_default()
    };

    let text: String = text.chars().take(TTS_MAX_CHARS).collect();
    let cancel = Arc::new(AtomicBool::new(false));

    let generation = {
        let state = app.state::<AppState>();
        let mut inner = state
            .tts
            .inner
            .lock()
            .map_err(|_| AppError::new("TTS_LOCK", "La voz está bloqueada."))?;

        // Una lectura nueva interrumpe la anterior: nunca se solapan.
        if let Some(previous) = inner.cancel.take() {
            previous.store(true, Ordering::SeqCst);
        }
        inner.generation += 1;
        inner.cancel = Some(Arc::clone(&cancel));
        inner.generation
    };

    let handle = app.clone();
    std::thread::spawn(move || {
        let result = run_speech(&text, &voice, &cancel);

        if let Some(state) = handle.try_state::<AppState>() {
            if let Ok(mut inner) = state.tts.inner.lock() {
                if inner.generation == generation {
                    inner.cancel = None;
                }
            }
        }

        let _ = handle.emit(
            "voice://speech-ended",
            SpeechEnded {
                generation,
                error: result.err().map(|err| err.message),
            },
        );
    });

    Ok(())
}

pub fn stop_speaking(app: &AppHandle) -> Result<(), AppError> {
    let state = app.state::<AppState>();
    let mut inner = state
        .tts
        .inner
        .lock()
        .map_err(|_| AppError::new("TTS_LOCK", "La voz está bloqueada."))?;

    if let Some(cancel) = inner.cancel.take() {
        cancel.store(true, Ordering::SeqCst);
    }
    inner.generation += 1;
    Ok(())
}

/// Voces SAPI instaladas y habilitadas. Disponible aunque el TTS esté
/// apagado, porque los ajustes necesitan listarlas antes de activarlo.
pub fn list_voices() -> Result<Vec<Voice>, AppError> {
    let output = powershell(VOICES_SCRIPT)
        .stdin(Stdio::null())
        .output()
        .map_err(|err| {
            AppError::new(
                "TTS_UNAVAILABLE",
                format!("No se pudo consultar las voces de Windows: {err}"),
            )
        })?;

    if !output.status.success() {
        let detail = String::from_utf8_lossy(&output.stderr);
        return Err(AppError::new(
            "TTS_ERROR",
            format!(
                "Windows no devolvió la lista de voces: {}",
                short(&detail, 240)
            ),
        ));
    }

    let stdout = String::from_utf8_lossy(&output.stdout);
    let voices = stdout
        .lines()
        .filter_map(|line| {
            let mut parts = line.split('\t');
            let name = parts.next()?.trim();
            let culture = parts.next().unwrap_or("").trim();
            let gender = parts.next().unwrap_or("").trim();
            if name.is_empty() {
                return None;
            }
            Some(Voice {
                name: name.to_string(),
                culture: culture.to_string(),
                gender: gender.to_string(),
            })
        })
        .collect();

    Ok(voices)
}

fn run_speech(text: &str, voice: &str, cancel: &AtomicBool) -> Result<(), AppError> {
    let mut command = powershell(SPEAK_SCRIPT);
    if !voice.is_empty() {
        command.env("DRAKO_VOICE", voice);
    }

    let mut child = command
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|err| {
            AppError::new(
                "TTS_UNAVAILABLE",
                format!("No se pudo iniciar la voz de Windows: {err}"),
            )
        })?;

    if let Some(mut stdin) = child.stdin.take() {
        stdin.write_all(text.as_bytes()).map_err(|err| {
            AppError::new(
                "TTS_ERROR",
                format!("No se pudo enviar el texto a la voz de Windows: {err}"),
            )
        })?;
        // Al soltarlo se cierra el pipe y SAPI recibe el final del texto.
    }

    loop {
        if cancel.load(Ordering::SeqCst) {
            let _ = child.kill();
            let _ = child.wait();
            return Ok(());
        }

        match child.try_wait() {
            Ok(Some(status)) => {
                if status.success() {
                    return Ok(());
                }
                let mut detail = String::new();
                if let Some(mut stderr) = child.stderr.take() {
                    let _ = stderr.read_to_string(&mut detail);
                }
                return Err(AppError::new(
                    "TTS_ERROR",
                    format!("La voz de Windows falló: {}", short(&detail, 240)),
                ));
            }
            Ok(None) => std::thread::sleep(Duration::from_millis(50)),
            Err(err) => {
                return Err(AppError::new(
                    "TTS_ERROR",
                    format!("La voz de Windows dejó de responder: {err}"),
                ))
            }
        }
    }
}

fn powershell(script: &str) -> Command {
    let encoded = encode_powershell(script);
    let mut command = Command::new("powershell.exe");
    command.args([
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "Bypass",
        "-EncodedCommand",
        &encoded,
    ]);

    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        // Sin ventana visible en ningún caso.
        command.creation_flags(CREATE_NO_WINDOW);
    }

    command
}

fn encode_powershell(script: &str) -> String {
    let bytes: Vec<u8> = script
        .encode_utf16()
        .flat_map(|unit| unit.to_le_bytes())
        .collect();
    ai::base64_encode(&bytes)
}

fn short(text: &str, max: usize) -> String {
    let cleaned = text.replace(['\n', '\r'], " ");
    if cleaned.chars().count() <= max {
        return cleaned;
    }
    let trimmed: String = cleaned.chars().take(max.saturating_sub(1)).collect();
    format!("{trimmed}…")
}

const SPEAK_SCRIPT: &str = r#"
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Speech
$stdin = [Console]::OpenStandardInput()
$reader = New-Object System.IO.StreamReader($stdin, [System.Text.Encoding]::UTF8)
$text = $reader.ReadToEnd()
if ([string]::IsNullOrWhiteSpace($text)) { exit 0 }
$synth = New-Object System.Speech.Synthesis.SpeechSynthesizer
$voice = $env:DRAKO_VOICE
if (-not [string]::IsNullOrWhiteSpace($voice)) {
    foreach ($installed in $synth.GetInstalledVoices()) {
        if ($installed.Enabled -and $installed.VoiceInfo.Name -eq $voice) {
            $synth.SelectVoice($voice)
            break
        }
    }
}
$synth.Speak($text)
$synth.Dispose()
"#;

const VOICES_SCRIPT: &str = r#"
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Speech
$synth = New-Object System.Speech.Synthesis.SpeechSynthesizer
foreach ($installed in $synth.GetInstalledVoices()) {
    if ($installed.Enabled) {
        $info = $installed.VoiceInfo
        "{0}`t{1}`t{2}" -f $info.Name, $info.Culture.Name, $info.Gender
    }
}
$synth.Dispose()
"#;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn no_permite_dos_grabaciones_simultaneas() {
        let state = VoiceState::new();
        let first = state.begin(60).expect("la primera debe empezar");
        assert_eq!(first.id, 1);
        assert_eq!(state.status().phase, "recording");

        let second = state.begin(60);
        assert_eq!(second.unwrap_err().code, "VOICE_BUSY");

        state.cancel().expect("cancelar");
        assert_eq!(state.status().phase, "idle");
        assert!(state.begin(60).is_ok());
    }

    #[test]
    fn el_clip_se_consume_una_sola_vez() {
        let state = VoiceState::new();
        let session = state.begin(60).expect("empezar");
        let id = session.id;

        assert!(state.finish_clip(id, vec![1, 2, 3]));
        let (_, clip) = state.take_clip().expect("clip disponible");
        assert_eq!(clip, vec![1, 2, 3]);
        assert_eq!(state.take_clip().unwrap_err().code, "VOICE_NO_AUDIO");
    }

    #[test]
    fn un_fallo_conserva_el_clip_para_reintentar() {
        let state = VoiceState::new();
        let session = state.begin(60).expect("empezar");
        let id = session.id;
        assert!(state.finish_clip(id, vec![9, 9]));

        let (session_id, clip) = state.take_clip().expect("clip");
        state.restore_clip(session_id, clip);

        let status = state.status();
        assert!(status.has_clip);
        assert_eq!(status.phase, "idle");
    }

    #[test]
    fn cancelar_invalida_el_resultado_en_vuelo() {
        let state = VoiceState::new();
        let session = state.begin(60).expect("empezar");
        let id = session.id;

        state.cancel().expect("cancelar");
        assert!(!state.finish_clip(id, vec![1]));
        assert!(!state.status().has_clip);
    }

    #[test]
    fn el_presupuesto_respeta_los_limites() {
        let now = Utc::now();
        let mut budget = TranscribeBudget::new(now);
        for _ in 0..TRANSCRIPTIONS_PER_HOUR {
            assert!(budget.try_acquire(now));
        }
        assert!(!budget.try_acquire(now));
        assert!(budget.try_acquire(now + chrono::Duration::hours(1)));
    }

    #[test]
    fn remuestrea_conservando_la_duracion() {
        let input = vec![0.5f32; 48_000];
        let output = resample(&input, 48_000, TARGET_RATE);
        assert_eq!(output.len(), 16_000);
        assert!((output[0] - 0.5).abs() < f32::EPSILON);
    }

    #[test]
    fn remuestrea_frecuencias_no_enteras() {
        let input = vec![0.25f32; 44_100];
        let output = resample(&input, 44_100, TARGET_RATE);
        assert_eq!(output.len(), 16_000);
    }

    #[test]
    fn escribe_cabecera_wav_valida() {
        let wav = encode_wav(&[0, 1, -1], TARGET_RATE);
        assert_eq!(&wav[0..4], b"RIFF");
        assert_eq!(&wav[8..12], b"WAVE");
        assert_eq!(wav.len(), 44 + 6);
        assert_eq!(u32::from_le_bytes([wav[24], wav[25], wav[26], wav[27]]), TARGET_RATE);
        assert_eq!(u16::from_le_bytes([wav[22], wav[23]]), 1);
    }

    #[test]
    fn la_duracion_maxima_se_limita() {
        assert_eq!(clamp_max_seconds(1), MIN_SECONDS);
        assert_eq!(clamp_max_seconds(30), 30);
        assert_eq!(clamp_max_seconds(900), MAX_SECONDS);
    }
}
