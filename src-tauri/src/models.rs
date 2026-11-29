use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Task {
    pub id: String,
    pub title: String,
    pub notes: Option<String>,
    pub status: String,
    pub priority: i64,
    pub due_date: Option<String>,
    pub due_time: Option<String>,
    pub source: String,
    pub created_at: String,
    pub updated_at: String,
    pub completed_at: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NewTask {
    pub title: String,
    pub notes: Option<String>,
    pub priority: Option<i64>,
    pub due_date: Option<String>,
    pub due_time: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskPatch {
    pub title: Option<String>,
    pub notes: Option<String>,
    pub priority: Option<i64>,
    pub due_date: Option<String>,
    pub due_time: Option<String>,
    #[serde(default)]
    pub clear_due_date: bool,
    #[serde(default)]
    pub clear_due_time: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Habit {
    pub id: String,
    pub name: String,
    pub color: String,
    pub target_per_week: i64,
    pub archived: bool,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HabitWithLogs {
    #[serde(flatten)]
    pub habit: Habit,
    pub logs: Vec<String>,
    pub streak: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FocusSession {
    pub id: String,
    pub label: String,
    pub duration_seconds: i64,
    pub completed: bool,
    pub started_at: String,
    pub ended_at: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FocusSessionInput {
    pub label: String,
    pub duration_seconds: i64,
    pub completed: bool,
    pub started_at: String,
    pub ended_at: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FocusStats {
    pub today_seconds: i64,
    pub week_seconds: i64,
    pub total_sessions: i64,
    pub completed_sessions: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatMessage {
    pub id: String,
    pub conversation_id: String,
    pub role: String,
    pub content: String,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Conversation {
    pub id: String,
    pub title: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatSendResult {
    pub user_message: ChatMessage,
    pub assistant_message: ChatMessage,
}

/// Candidatos de memoria detectados tras una respuesta. Llegan ya
/// persistidos como `pending`: el usuario decide si se confirman.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MemoryCandidateEvent {
    pub conversation_id: String,
    pub candidates: Vec<Memory>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Memory {
    pub id: String,
    pub kind: String,
    pub content: String,
    pub source: String,
    pub source_ref: Option<String>,
    pub status: String,
    pub confidence: Option<f64>,
    pub expires_at: Option<String>,
    pub expired: bool,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MemoryPatch {
    pub content: Option<String>,
    pub kind: Option<String>,
    pub expires_at: Option<String>,
    #[serde(default)]
    pub clear_expires_at: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskRef {
    pub id: String,
    pub title: String,
    pub due_date: Option<String>,
    pub due_time: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskDraft {
    pub title: String,
    pub notes: Option<String>,
    pub priority: i64,
    pub due_date: Option<String>,
    pub due_time: Option<String>,
    pub date_source: String,
    pub date_confidence: f64,
    pub requires_date_review: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskDraftInput {
    pub title: String,
    pub notes: Option<String>,
    pub priority: Option<i64>,
    pub due_date: Option<String>,
    pub due_time: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "kind")]
pub enum ActionProposal {
    #[serde(rename = "task.create", rename_all = "camelCase")]
    Create {
        id: String,
        confidence: f64,
        created_at: String,
        expires_at: String,
        draft: TaskDraft,
    },
    #[serde(rename = "task.update", rename_all = "camelCase")]
    Update {
        id: String,
        confidence: f64,
        created_at: String,
        expires_at: String,
        task: TaskRef,
        draft: TaskDraft,
    },
    #[serde(rename = "task.complete", rename_all = "camelCase")]
    Complete {
        id: String,
        confidence: f64,
        created_at: String,
        expires_at: String,
        task: TaskRef,
    },
}

impl ActionProposal {
    pub fn id(&self) -> &str {
        match self {
            Self::Create { id, .. } | Self::Update { id, .. } | Self::Complete { id, .. } => id,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "kind")]
pub enum AppliedAction {
    #[serde(rename = "task.create", rename_all = "camelCase")]
    Create { task: Task },
    #[serde(rename = "task.update", rename_all = "camelCase")]
    Update { task: Task },
    #[serde(rename = "task.complete", rename_all = "camelCase")]
    Complete { task: Task },
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DigestMetric {
    pub key: String,
    pub label: String,
    pub value: String,
}

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct DigestTasks {
    pub pending: i64,
    pub due_today: i64,
    pub overdue: i64,
    pub completed_today: i64,
}

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct DigestHabits {
    pub active: i64,
    pub completed_today: i64,
}

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct DigestFocus {
    pub seconds_today: i64,
    pub sessions_today: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DailyDigest {
    pub day: String,
    pub headline: String,
    pub body: String,
    pub metrics: Vec<DigestMetric>,
    pub tasks: DigestTasks,
    pub habits: DigestHabits,
    pub focus: DigestFocus,
    pub has_data: bool,
}

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ActivityTasks {
    pub created: i64,
    pub completed: i64,
    pub pending: i64,
    pub overdue: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ActivityHabit {
    pub id: String,
    pub name: String,
    pub color: String,
    pub target_per_week: i64,
    pub days_completed: i64,
    pub days_in_range: i64,
    pub rate: f64,
    pub streak: i64,
}

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct DayValue {
    pub day: String,
    pub value: i64,
}

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ActivityFocus {
    pub total_seconds: i64,
    pub sessions: i64,
    pub completed_sessions: i64,
    pub by_day: Vec<DayValue>,
}

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ActivityDay {
    pub day: String,
    pub tasks_completed: i64,
    pub focus_seconds: i64,
    pub habits_completed: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ActivityReport {
    pub from: String,
    pub to: String,
    pub days: i64,
    pub tasks: ActivityTasks,
    pub habits: Vec<ActivityHabit>,
    pub focus: ActivityFocus,
    pub daily: Vec<ActivityDay>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SystemInfo {
    pub os: String,
    pub os_version: String,
    pub hostname: String,
    pub cpu_count: usize,
    pub total_memory_gb: f64,
    pub free_memory_gb: f64,
    pub app_version: String,
    pub db_path: String,
    pub data_dir: String,
    pub uptime_seconds: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DirEntry {
    pub name: String,
    pub path: String,
    pub is_directory: bool,
    pub size: u64,
    pub modified: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DirListing {
    pub path: String,
    pub parent: Option<String>,
    pub entries: Vec<DirEntry>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DirectoryRoot {
    pub label: String,
    pub path: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LaunchApp {
    pub name: String,
    pub path: String,
    /// `user` si viene del menú Inicio del usuario, `system` si es del equipo.
    pub source: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiConfig {
    pub provider: String,
    pub model: String,
    pub base_url: String,
    pub has_key: bool,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiConfigInput {
    pub provider: String,
    pub model: String,
    pub base_url: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiModelInfo {
    pub id: String,
}

/// Resultado de «Probar conexión»: si el modelo respondió, cuánto tardó,
/// la lista de modelos disponibles y el error exacto si algo falló.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiConnectionTest {
    pub ok: bool,
    pub model: String,
    pub latency_ms: u64,
    pub detail: String,
    pub error: Option<String>,
    pub models: Vec<AiModelInfo>,
    pub models_error: Option<String>,
}

#[cfg(test)]
mod tests {
    use super::{AiConnectionTest, AiModelInfo};

    #[test]
    fn el_resultado_de_conexion_usa_camel_case() {
        let result = AiConnectionTest {
            ok: true,
            model: "modelo".to_string(),
            latency_ms: 1200,
            detail: "ok".to_string(),
            error: None,
            models: vec![AiModelInfo {
                id: "modelo".to_string(),
            }],
            models_error: None,
        };

        let json = serde_json::to_value(&result).expect("serializa");
        assert_eq!(json["latencyMs"], 1200);
        assert_eq!(json["models"][0]["id"], "modelo");
        assert!(json.get("modelsError").is_some());
        assert!(json.get("latency_ms").is_none());
    }
}
