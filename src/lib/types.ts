/**
 * Contratos de datos compartidos entre Rust y TypeScript.
 * Los structs de Rust usan `#[serde(rename_all = "camelCase")]`,
 * por lo que estos tipos son el espejo exacto de lo que viaja por IPC.
 */

export type TaskStatus = "pending" | "done";

export interface Task {
  id: string;
  title: string;
  notes: string | null;
  status: TaskStatus;
  /** 0 = baja, 1 = normal, 2 = alta */
  priority: number;
  /** Fecha local `YYYY-MM-DD` */
  dueDate: string | null;
  /** Hora local `HH:MM`; siempre acompañada de `dueDate` */
  dueTime: string | null;
  /** `manual` o `ai` */
  source: string;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
}

export interface NewTask {
  title: string;
  notes?: string | null;
  priority?: number;
  dueDate?: string | null;
  dueTime?: string | null;
}

/** Posposiciones rápidas que calcula Rust en hora local. */
export type DeferPreset = "hour" | "tonight" | "tomorrow" | "weekend";

export interface ShortcutStatus {
  accelerator: string;
  available: boolean;
}

export interface Habit {
  id: string;
  name: string;
  color: string;
  targetPerWeek: number;
  archived: boolean;
  createdAt: string;
}

export interface HabitWithLogs extends Habit {
  /** Días `YYYY-MM-DD` marcados como cumplidos */
  logs: string[];
  /** Racha actual en días consecutivos */
  streak: number;
}

export interface FocusSession {
  id: string;
  label: string;
  durationSeconds: number;
  completed: boolean;
  startedAt: string;
  endedAt: string;
}

export interface FocusStats {
  todaySeconds: number;
  weekSeconds: number;
  totalSessions: number;
  completedSessions: number;
}

export type MessageRole = "user" | "assistant" | "system";

export interface ChatMessage {
  id: string;
  conversationId: string;
  role: MessageRole;
  content: string;
  createdAt: string;
}

export interface Conversation {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
}

export interface ChatSendResult {
  userMessage: ChatMessage;
  assistantMessage: ChatMessage;
}

export type MemoryKind = "preference" | "fact" | "temporary";
export type MemoryStatus = "confirmed" | "pending";

export interface Memory {
  id: string;
  kind: string;
  content: string;
  source: string;
  sourceRef: string | null;
  status: MemoryStatus;
  confidence: number | null;
  /** Caducidad local `YYYY-MM-DD` para recuerdos temporales */
  expiresAt: string | null;
  expired: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface MemoryPatch {
  content?: string;
  kind?: string;
  expiresAt?: string | null;
  clearExpiresAt?: boolean;
}

export interface MemoryCandidateEvent {
  conversationId: string;
  candidates: Memory[];
}

/* ------------------------------------------------------------------ */
/* Acciones propuestas por la IA                                      */
/* ------------------------------------------------------------------ */

export interface TaskRef {
  id: string;
  title: string;
  dueDate: string | null;
  dueTime: string | null;
}

export interface TaskDraft {
  title: string;
  notes: string | null;
  priority: number;
  dueDate: string | null;
  dueTime: string | null;
  dateSource: "explicit" | "relative" | "inferred" | "none" | string;
  dateConfidence: number;
  /** Una fecha ambigua exige revisión antes de confirmar */
  requiresDateReview: boolean;
}

export interface TaskDraftInput {
  title: string;
  notes?: string | null;
  priority?: number;
  dueDate?: string | null;
  dueTime?: string | null;
}

export type ActionProposal =
  | {
      kind: "task.create";
      id: string;
      confidence: number;
      createdAt: string;
      expiresAt: string;
      draft: TaskDraft;
    }
  | {
      kind: "task.update";
      id: string;
      confidence: number;
      createdAt: string;
      expiresAt: string;
      task: TaskRef;
      draft: TaskDraft;
    }
  | {
      kind: "task.complete";
      id: string;
      confidence: number;
      createdAt: string;
      expiresAt: string;
      task: TaskRef;
    };

export type AppliedAction =
  | { kind: "task.create"; task: Task }
  | { kind: "task.update"; task: Task }
  | { kind: "task.complete"; task: Task };

/* ------------------------------------------------------------------ */
/* Actividad                                                          */
/* ------------------------------------------------------------------ */

export interface ActivityTasks {
  created: number;
  completed: number;
  pending: number;
  overdue: number;
}

export interface ActivityHabit {
  id: string;
  name: string;
  color: string;
  targetPerWeek: number;
  daysCompleted: number;
  daysInRange: number;
  /** Porcentaje 0–100 dentro del rango consultado */
  rate: number;
  streak: number;
}

export interface DayValue {
  day: string;
  value: number;
}

export interface ActivityFocus {
  totalSeconds: number;
  sessions: number;
  completedSessions: number;
  byDay: DayValue[];
}

export interface ActivityDay {
  day: string;
  tasksCompleted: number;
  focusSeconds: number;
  habitsCompleted: number;
}

export interface ActivityReport {
  from: string;
  to: string;
  days: number;
  tasks: ActivityTasks;
  habits: ActivityHabit[];
  focus: ActivityFocus;
  daily: ActivityDay[];
}

export interface SystemInfo {
  os: string;
  osVersion: string;
  hostname: string;
  cpuCount: number;
  totalMemoryGb: number;
  freeMemoryGb: number;
  appVersion: string;
  dbPath: string;
  dataDir: string;
  uptimeSeconds: number;
}

export interface DirEntry {
  name: string;
  path: string;
  isDirectory: boolean;
  size: number;
  modified: string | null;
}

export interface DirListing {
  path: string;
  parent: string | null;
  entries: DirEntry[];
}

export interface DirectoryRoot {
  label: string;
  path: string;
}

export interface LaunchApp {
  name: string;
  path: string;
  /** `user` si viene del menú Inicio del usuario; `system` si es del equipo. */
  source: string;
}

export interface AiConfig {
  provider: string;
  model: string;
  baseUrl: string;
  hasKey: boolean;
}

export interface AiModelInfo {
  id: string;
}

export interface AiConnectionTest {
  ok: boolean;
  model: string;
  latencyMs: number;
  detail: string;
  error: string | null;
  models: AiModelInfo[];
  modelsError: string | null;
}

export interface KeyStatus {
  provider: string;
  hasKey: boolean;
}

export interface AppErrorShape {
  code: string;
  message: string;
}

export type PermissionKey =
  | "pc.system_info"
  | "pc.read_files"
  | "pc.open_paths"
  | "pc.launch_apps"
  | "pc.microphone"
  | "actions.without_confirmation";

/* ------------------------------------------------------------------ */
/* Voz                                                                */
/* ------------------------------------------------------------------ */

export type VoicePhase = "idle" | "recording" | "processing";

export interface VoiceStatus {
  phase: VoicePhase;
  elapsedMs: number;
  maxSeconds: number;
  /** Hay un clip en memoria pendiente de transcribir o reintentar. */
  hasClip: boolean;
  session: number;
}

export interface VoiceLevelEvent {
  session: number;
  /** Nivel normalizado 0–1 para el medidor. */
  level: number;
  elapsedMs: number;
}

export type VoiceStopReason = "manual" | "timeout" | "cancelled" | "error" | string;

export interface VoiceStoppedEvent {
  session: number;
  reason: VoiceStopReason;
  status: VoiceStatus;
}

export interface VoiceErrorEvent {
  session: number;
  code: string;
  message: string;
}

export interface SpeechEndedEvent {
  generation: number;
  error: string | null;
}

/** Estado de expresión que viaja entre la ventana principal y la isla. */
export interface DrakoMoodEvent {
  mood: string;
  priority: number;
  /** Nivel de voz 0–1 cuando el origen es el micrófono. */
  level: number;
  source: string;
  seq: number;
  at: number;
  /** 0 significa «hasta que se limpie». */
  ttlMs: number;
}

export interface Transcription {
  text: string;
}

export interface VoiceOption {
  name: string;
  culture: string;
  gender: string;
}

export interface PermissionDefinition {
  key: PermissionKey;
  label: string;
  description: string;
  risk: "low" | "medium" | "high";
  requiresConfirmation: boolean;
}

export interface RuntimeSummary {
  desktop: boolean;
  appVersion: string;
  dbPath: string;
  dataDir: string;
}

export interface DigestMetric {
  key: string;
  label: string;
  value: string;
}

export interface IslandAction {
  label: string;
  /** Vista permitida por el backend (`tasks`, `activity`, …) */
  view: string;
}

/** Aviso que Drako Island muestra sobre la ventana compacta. */
export interface IslandNotice {
  id: string;
  kind: "welcome" | "tasks" | "habits" | "digest" | "ai" | "reminder" | string;
  title: string;
  body: string;
  /** Expresión de Drako; `DrakoMood` en la UI, cadena en el contrato. */
  mood: string;
  primaryLabel: string;
  /** Solo el resumen diario envía métricas reales. */
  metrics?: DigestMetric[];
  action?: IslandAction | null;
  /** Si es un recordatorio: tarea que se puede completar desde la isla. */
  taskId?: string | null;
  /** Minutos que aplica el botón «Posponer». */
  snoozeMinutes?: number | null;
}

export type IslandMode = "compact" | "notice" | "expanded";

/* ------------------------------------------------------------------ */
/* Búsqueda global                                                    */
/* ------------------------------------------------------------------ */

export interface SearchTaskHit {
  id: string;
  title: string;
  status: TaskStatus;
  dueDate: string | null;
  dueTime: string | null;
}

export interface SearchHabitHit {
  id: string;
  name: string;
  archived: boolean;
}

export interface SearchMemoryHit {
  id: string;
  content: string;
  kind: string;
}

export interface SearchMessageHit {
  id: string;
  conversationId: string;
  conversationTitle: string;
  content: string;
  role: MessageRole;
  createdAt: string;
}

/** Resultados agrupados por tipo, en el orden en que se muestran. */
export interface SearchResults {
  tasks: SearchTaskHit[];
  habits: SearchHabitHit[];
  memories: SearchMemoryHit[];
  messages: SearchMessageHit[];
}

/* ------------------------------------------------------------------ */
/* Registro de acciones sobre Windows                                 */
/* ------------------------------------------------------------------ */

export type ActionKind = "open_path" | "launch_app" | "list_dir";
export type ActionResult = "ok" | "denied" | "error";

export interface ActionLogEntry {
  id: string;
  kind: ActionKind;
  /** Ruta abierta o acceso directo iniciado. */
  target: string;
  /** Motivo cuando el resultado no es `ok`. */
  detail: string | null;
  result: ActionResult;
  createdAt: string;
}

/* ------------------------------------------------------------------ */
/* Copias de seguridad locales                                        */
/* ------------------------------------------------------------------ */

export interface BackupEntry {
  fileName: string;
  path: string;
  sizeBytes: number;
  createdAt: string;
}

export interface BackupRestoreResult {
  restored: BackupEntry;
  safety: BackupEntry;
}
