use chrono::{Duration, Local, SecondsFormat, Utc};
use tauri::State;

use crate::ai;
use crate::commands::tasks;
use crate::db;
use crate::error::AppError;
use crate::extraction::{self, ParsedTaskAction};
use crate::models::{ActionProposal, AppliedAction, TaskDraft, TaskDraftInput, TaskRef};
use crate::state::AppState;
use crate::validation::{validate_ai_due, validate_due, validate_notes};

fn requires_date_review(action: &ParsedTaskAction) -> bool {
    match action.date_source.as_str() {
        "explicit" => action.date_confidence < 0.6,
        "relative" => action.date_confidence < 0.8,
        _ => action.due_date.is_some() || action.due_time.is_some(),
    }
}

fn action_due(
    action: &ParsedTaskAction,
    today: chrono::NaiveDate,
) -> Option<(Option<String>, Option<String>)> {
    validate_ai_due(action.due_date.clone(), action.due_time.clone(), today).ok()
}

fn draft_input(draft: &TaskDraft) -> TaskDraftInput {
    TaskDraftInput {
        title: draft.title.clone(),
        notes: draft.notes.clone(),
        priority: Some(draft.priority),
        due_date: draft.due_date.clone(),
        due_time: draft.due_time.clone(),
    }
}

fn build_proposal(
    conn: &rusqlite::Connection,
    action: ParsedTaskAction,
    confidence: f64,
    today: chrono::NaiveDate,
    created_at: &str,
    expires_at: &str,
) -> Result<Option<ActionProposal>, AppError> {
    let id = db::new_id();

    match action.kind.as_str() {
        "task.create" => {
            let Some(title) = action.title.clone() else {
                return Ok(None);
            };
            let Ok(notes) = validate_notes(action.notes.clone()) else {
                return Ok(None);
            };
            let Some((due_date, due_time)) = action_due(&action, today) else {
                return Ok(None);
            };

            Ok(Some(ActionProposal::Create {
                id,
                confidence,
                created_at: created_at.to_string(),
                expires_at: expires_at.to_string(),
                draft: TaskDraft {
                    title,
                    notes,
                    priority: action.priority.unwrap_or(1).clamp(0, 2),
                    due_date,
                    due_time,
                    date_source: action.date_source.clone(),
                    date_confidence: action.date_confidence,
                    requires_date_review: requires_date_review(&action),
                },
            }))
        }
        "task.update" => {
            let Some(task_id) = action.task_id.as_deref() else {
                return Ok(None);
            };
            let Ok(current) = tasks::fetch(conn, task_id) else {
                return Ok(None);
            };

            let title = action.title.clone().unwrap_or_else(|| current.title.clone());
            let notes = match action.notes.clone() {
                Some(value) => match validate_notes(Some(value)) {
                    Ok(notes) => notes,
                    Err(_) => return Ok(None),
                },
                None => current.notes.clone(),
            };
            let priority = action.priority.unwrap_or(current.priority).clamp(0, 2);

            let (due_date, due_time) = if action.clear_due_date {
                (None, None)
            } else if action.due_date.is_some() || action.due_time.is_some() {
                let Some((day, time)) = action_due(&action, today) else {
                    return Ok(None);
                };
                (day, time)
            } else {
                (current.due_date.clone(), current.due_time.clone())
            };

            let date_changed =
                due_date != current.due_date || due_time != current.due_time;

            Ok(Some(ActionProposal::Update {
                id,
                confidence,
                created_at: created_at.to_string(),
                expires_at: expires_at.to_string(),
                task: TaskRef {
                    id: current.id,
                    title: current.title,
                    due_date: current.due_date,
                    due_time: current.due_time,
                },
                draft: TaskDraft {
                    title,
                    notes,
                    priority,
                    due_date,
                    due_time,
                    date_source: action.date_source.clone(),
                    date_confidence: action.date_confidence,
                    requires_date_review: date_changed && requires_date_review(&action),
                },
            }))
        }
        "task.complete" => {
            let Some(task_id) = action.task_id.as_deref() else {
                return Ok(None);
            };
            let Ok(current) = tasks::fetch(conn, task_id) else {
                return Ok(None);
            };

            Ok(Some(ActionProposal::Complete {
                id,
                confidence,
                created_at: created_at.to_string(),
                expires_at: expires_at.to_string(),
                task: TaskRef {
                    id: current.id,
                    title: current.title,
                    due_date: current.due_date,
                    due_time: current.due_time,
                },
            }))
        }
        _ => Ok(None),
    }
}

/// Pide a la IA una interpretación de tareas. No escribe nada: devuelve
/// propuestas en memoria que caducan a los 10 minutos.
#[tauri::command]
pub async fn actions_propose(
    state: State<'_, AppState>,
    text: String,
) -> Result<Vec<ActionProposal>, AppError> {
    let text = text.trim();
    if text.is_empty() {
        return Err(AppError::invalid("Escribe qué quieres hacer con tus tareas."));
    }
    if text.chars().count() > 2000 {
        return Err(AppError::invalid(
            "La petición es demasiado larga (máximo 2000 caracteres).",
        ));
    }

    let (provider, model, base_url, candidates) = {
        let conn = state.conn()?;
        let provider = db::get_setting(&conn, "ai.provider")?.unwrap_or_else(|| "none".to_string());
        let model = db::get_setting(&conn, "ai.model")?.unwrap_or_default();
        let base_url = db::get_setting(&conn, "ai.baseUrl")?
            .unwrap_or_else(|| db::DEFAULT_AI_BASE_URL.to_string());
        let candidates = tasks::pending_refs(&conn, 50)?;
        (provider, model, base_url, candidates)
    };

    if provider == "none" {
        return Err(AppError::new(
            "NO_PROVIDER",
            "No hay proveedor de IA configurado. Ve a Ajustes → Inteligencia artificial.",
        ));
    }

    let api_key = ai::get_key(&provider)?;
    let now = Local::now();
    let today = now.date_naive();
    let system_prompt = extraction::task_system_prompt(today, now.time(), &candidates);

    let raw = ai::complete(ai::CompletionRequest {
        model,
        base_url,
        api_key,
        system_prompt,
        history: Vec::new(),
        user_message: text.to_string(),
        timeout_secs: Some(20),
    })
    .await?;

    let plan = extraction::parse_task_actions(&raw, today, &candidates)?;
    if plan.actions.is_empty() {
        return Ok(Vec::new());
    }

    let created_at = db::now_iso();
    let expires_at = (Utc::now() + Duration::minutes(10))
        .to_rfc3339_opts(SecondsFormat::Millis, true);

    let mut proposals = Vec::new();
    {
        let conn = state.conn()?;
        for action in plan.actions {
            if let Some(proposal) = build_proposal(
                &conn,
                action,
                plan.confidence,
                today,
                &created_at,
                &expires_at,
            )? {
                proposals.push(proposal);
            }
        }
    }

    {
        let mut store = state.proposals()?;
        let now = Utc::now();
        for proposal in &proposals {
            store.insert(proposal.clone(), now);
        }
    }

    Ok(proposals)
}

#[tauri::command]
pub fn actions_confirm(
    state: State<'_, AppState>,
    id: String,
    input: Option<TaskDraftInput>,
) -> Result<AppliedAction, AppError> {
    let proposal = state.proposals()?.take(&id, Utc::now())?;

    let needs_review = match &proposal {
        ActionProposal::Create { draft, .. } | ActionProposal::Update { draft, .. } => {
            draft.requires_date_review
        }
        ActionProposal::Complete { .. } => false,
    };

    // Las fechas ambiguas no se aplican a ciegas: el usuario debe corregir
    // o confirmar explícitamente el día y la hora.
    if needs_review && input.is_none() {
        state.proposals()?.insert(proposal, Utc::now());
        return Err(AppError::new(
            "DATE_REVIEW_REQUIRED",
            "Revisa la fecha propuesta antes de confirmar la tarea.",
        ));
    }

    let conn = state.conn()?;

    match proposal {
        ActionProposal::Create { draft, .. } => {
            let input = input.unwrap_or_else(|| draft_input(&draft));
            let (due_date, due_time) = validate_due(input.due_date, input.due_time)?;
            let task = tasks::create_task(
                &conn,
                &input.title,
                input.notes,
                input.priority.unwrap_or(1),
                due_date,
                due_time,
                "ai",
            )?;
            Ok(AppliedAction::Create { task })
        }
        ActionProposal::Update { task, draft, .. } => {
            let input = input.unwrap_or_else(|| draft_input(&draft));
            let (due_date, due_time) = validate_due(input.due_date, input.due_time)?;
            let updated = tasks::apply_values(
                &conn,
                &task.id,
                &input.title,
                input.notes,
                input.priority.unwrap_or(1),
                due_date,
                due_time,
            )?;
            Ok(AppliedAction::Update { task: updated })
        }
        ActionProposal::Complete { task, .. } => {
            let updated = tasks::set_completed(&conn, &task.id, true)?;
            Ok(AppliedAction::Complete { task: updated })
        }
    }
}

#[tauri::command]
pub fn actions_dismiss(state: State<'_, AppState>, id: String) -> Result<bool, AppError> {
    Ok(state.proposals()?.remove(&id))
}

#[tauri::command]
pub fn actions_list(state: State<'_, AppState>) -> Result<Vec<ActionProposal>, AppError> {
    Ok(state.proposals()?.list(Utc::now()))
}
