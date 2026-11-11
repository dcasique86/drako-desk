use std::collections::HashMap;
use std::sync::{Mutex, MutexGuard};

use chrono::{DateTime, Duration, NaiveDate, Utc};
use rusqlite::Connection;

use crate::error::AppError;
use crate::models::ActionProposal;
use crate::voice::{TtsState, VoiceState};

const PROPOSAL_TTL_MINUTES: i64 = 10;
const EXTRACTION_PER_HOUR: u32 = 40;
const EXTRACTION_PER_DAY: u32 = 150;
const EXTRACTION_COOLDOWN_SECS: i64 = 15;

pub struct PendingProposal {
    pub proposal: ActionProposal,
    pub expires_at: DateTime<Utc>,
}

/// Propuestas tipadas pendientes de confirmación. Viven solo en memoria:
/// si la app se reinicia, desaparecen y el usuario vuelve a pedirlas.
#[derive(Default)]
pub struct ProposalStore {
    items: HashMap<String, PendingProposal>,
}

impl ProposalStore {
    pub fn insert(&mut self, proposal: ActionProposal, now: DateTime<Utc>) {
        self.items.insert(
            proposal.id().to_string(),
            PendingProposal {
                proposal,
                expires_at: now + Duration::minutes(PROPOSAL_TTL_MINUTES),
            },
        );
    }

    pub fn take(&mut self, id: &str, now: DateTime<Utc>) -> Result<ActionProposal, AppError> {
        let pending = self
            .items
            .remove(id)
            .ok_or_else(|| AppError::new("PROPOSAL_NOT_FOUND", "La propuesta ya no está disponible."))?;

        if pending.expires_at < now {
            return Err(AppError::new(
                "PROPOSAL_EXPIRED",
                "La propuesta caducó. Vuelve a pedírsela a Drako.",
            ));
        }
        Ok(pending.proposal)
    }

    pub fn remove(&mut self, id: &str) -> bool {
        self.items.remove(id).is_some()
    }

    pub fn purge(&mut self, now: DateTime<Utc>) {
        self.items.retain(|_, pending| pending.expires_at >= now);
    }

    pub fn list(&mut self, now: DateTime<Utc>) -> Vec<ActionProposal> {
        self.purge(now);
        let mut items: Vec<ActionProposal> = self
            .items
            .values()
            .map(|pending| pending.proposal.clone())
            .collect();
        items.sort_by(|a, b| a.id().cmp(b.id()));
        items
    }
}

/// Presupuesto best-effort para la extracción de memoria. Evita que un
/// bucle de mensajes dispare decenas de llamadas a la API.
pub struct ExtractionBudget {
    hour_window: DateTime<Utc>,
    hour_count: u32,
    day: NaiveDate,
    day_count: u32,
    last_by_conversation: HashMap<String, DateTime<Utc>>,
}

impl ExtractionBudget {
    pub fn new(now: DateTime<Utc>) -> Self {
        Self {
            hour_window: now,
            hour_count: 0,
            day: now.date_naive(),
            day_count: 0,
            last_by_conversation: HashMap::new(),
        }
    }

    pub fn try_acquire(&mut self, now: DateTime<Utc>, conversation_id: &str) -> bool {
        if now - self.hour_window >= Duration::hours(1) {
            self.hour_window = now;
            self.hour_count = 0;
        }
        if now.date_naive() != self.day {
            self.day = now.date_naive();
            self.day_count = 0;
        }

        if self.hour_count >= EXTRACTION_PER_HOUR || self.day_count >= EXTRACTION_PER_DAY {
            return false;
        }

        if let Some(last) = self.last_by_conversation.get(conversation_id) {
            if (now - *last).num_seconds() < EXTRACTION_COOLDOWN_SECS {
                return false;
            }
        }

        self.last_by_conversation
            .retain(|_, last| (now - *last).num_minutes() < 60);
        self.last_by_conversation
            .insert(conversation_id.to_string(), now);
        self.hour_count += 1;
        self.day_count += 1;
        true
    }
}

/// Estado compartido gestionado por Tauri. La conexión vive detrás de un
/// `Mutex` porque `rusqlite::Connection` no es `Sync`.
pub struct AppState {
    pub db: Mutex<Connection>,
    pub db_path: String,
    pub data_dir: String,
    /// Dictado y lectura en voz alta. Son estados independientes: un fallo
    /// de transcripción nunca afecta a la reproducción y viceversa.
    pub voice: VoiceState,
    pub tts: TtsState,
    proposals: Mutex<ProposalStore>,
    extraction_budget: Mutex<ExtractionBudget>,
}

impl AppState {
    pub fn new(conn: Connection, db_path: String, data_dir: String) -> Self {
        Self {
            db: Mutex::new(conn),
            db_path,
            data_dir,
            voice: VoiceState::new(),
            tts: TtsState::new(),
            proposals: Mutex::new(ProposalStore::default()),
            extraction_budget: Mutex::new(ExtractionBudget::new(Utc::now())),
        }
    }

    pub fn conn(&self) -> Result<MutexGuard<'_, Connection>, AppError> {
        self.db
            .lock()
            .map_err(|_| AppError::new("DB_LOCK", "La base de datos está bloqueada."))
    }

    pub fn proposals(&self) -> Result<MutexGuard<'_, ProposalStore>, AppError> {
        self.proposals
            .lock()
            .map_err(|_| AppError::new("PROPOSAL_LOCK", "Las propuestas están bloqueadas."))
    }

    pub fn extraction(&self) -> Result<MutexGuard<'_, ExtractionBudget>, AppError> {
        self.extraction_budget
            .lock()
            .map_err(|_| AppError::new("EXTRACTION_LOCK", "La extracción está bloqueada."))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::TaskDraft;

    fn proposal(id: &str) -> ActionProposal {
        ActionProposal::Create {
            id: id.to_string(),
            confidence: 0.9,
            created_at: "2026-11-06T08:00:00.000Z".to_string(),
            expires_at: "2026-11-06T08:10:00.000Z".to_string(),
            draft: TaskDraft {
                title: "Llamar".to_string(),
                notes: None,
                priority: 1,
                due_date: None,
                due_time: None,
                date_source: "none".to_string(),
                date_confidence: 1.0,
                requires_date_review: false,
            },
        }
    }

    #[test]
    fn la_propuesta_se_consume_una_sola_vez() {
        let now = Utc::now();
        let mut store = ProposalStore::default();
        store.insert(proposal("p1"), now);

        assert!(store.take("p1", now).is_ok());
        assert!(store.take("p1", now).is_err());
    }

    #[test]
    fn la_propuesta_caducada_no_se_aplica() {
        let now = Utc::now();
        let mut store = ProposalStore::default();
        store.insert(proposal("p1"), now);
        let result = store.take("p1", now + Duration::minutes(11));
        assert_eq!(result.unwrap_err().code, "PROPOSAL_EXPIRED");
    }

    #[test]
    fn el_presupuesto_respeta_el_enfriamiento_por_conversacion() {
        let now = Utc::now();
        let mut budget = ExtractionBudget::new(now);
        assert!(budget.try_acquire(now, "c1"));
        assert!(!budget.try_acquire(now + Duration::seconds(5), "c1"));
        assert!(budget.try_acquire(now + Duration::seconds(16), "c1"));
        assert!(budget.try_acquire(now + Duration::seconds(16), "c2"));
    }
}
