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
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
}

export interface NewTask {
  title: string;
  notes?: string | null;
  priority?: number;
  dueDate?: string | null;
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

export interface Memory {
  id: string;
  kind: string;
  content: string;
  createdAt: string;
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

export interface AiConfig {
  provider: string;
  model: string;
  baseUrl: string;
  hasKey: boolean;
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
  | "actions.without_confirmation";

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

/** Aviso que Drako Island muestra sobre la ventana compacta. */
export interface IslandNotice {
  id: string;
  kind: "welcome" | "tasks" | "habits" | "ai" | string;
  title: string;
  body: string;
  /** Expresión de Drako; `DrakoMood` en la UI, cadena en el contrato. */
  mood: string;
  primaryLabel: string;
}

export type IslandMode = "compact" | "notice" | "expanded";
