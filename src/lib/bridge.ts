/**
 * Puente único entre la interfaz y el backend.
 *
 * - En escritorio (Tauri) cada función llama a un comando Rust real.
 * - En navegador (solo desarrollo de UI) se usa un backend local de
 *   localStorage para poder iterar el diseño. La UI muestra un aviso
 *   permanente cuando esto ocurre: no hay IA, ni acceso al sistema,
 *   ni datos reales del equipo.
 */

import { invoke } from "@tauri-apps/api/core";
import type {
  ActionLogEntry,
  ActionProposal,
  ActivityReport,
  AiConfig,
  AiConnectionTest,
  AppliedAction,
  BackupEntry,
  BackupRestoreResult,
  ChatMessage,
  ChatSendResult,
  Conversation,
  DeferPreset,
  DirListing,
  DirectoryRoot,
  DrakoMoodEvent,
  FocusSession,
  FocusStats,
  Habit,
  HabitWithLogs,
  IslandMode,
  IslandNotice,
  LaunchApp,
  Memory,
  MemoryCandidateEvent,
  MemoryPatch,
  NewTask,
  PermissionKey,
  SearchResults,
  ShortcutStatus,
  SpeechEndedEvent,
  SystemInfo,
  Task,
  TaskDraftInput,
  Transcription,
  VoiceErrorEvent,
  VoiceLevelEvent,
  VoiceOption,
  VoiceStatus,
  VoiceStoppedEvent,
} from "./types";
import { computeStreak, todayKey, toDayKey } from "./time";

export const isDesktop: boolean =
  typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

export class AppError extends Error {
  code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "AppError";
    this.code = code;
  }
}

function normalizeError(err: unknown): AppError {
  if (err instanceof AppError) return err;
  if (err && typeof err === "object" && "code" in err && "message" in err) {
    return new AppError(String((err as { code: unknown }).code), String((err as { message: unknown }).message));
  }
  if (typeof err === "string") return new AppError("UNKNOWN", err);
  if (err instanceof Error) return new AppError("UNKNOWN", err.message);
  return new AppError("UNKNOWN", "Error inesperado");
}

const listeners = new Set<() => void>();

/** Suscribe la UI a cambios de datos (para refrescar contadores). */
export function onDataChanged(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function notify(): void {
  for (const fn of listeners) fn();
}

async function call<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  try {
    if (isDesktop) {
      return await invoke<T>(cmd, args);
    }
    const result = await browserBackend<T>(cmd, args ?? {});
    notify();
    return result;
  } catch (err) {
    throw normalizeError(err);
  }
}

/* ------------------------------------------------------------------ */
/* Tareas                                                             */
/* ------------------------------------------------------------------ */

export const tasksApi = {
  list: () => call<Task[]>("tasks_list"),
  create: (input: NewTask) => call<Task>("tasks_create", { input }),
  update: (
    id: string,
    patch: Partial<NewTask> & { clearDueDate?: boolean; clearDueTime?: boolean },
  ) => call<Task>("tasks_update", { id, patch }),
  toggle: (id: string) => call<Task>("tasks_toggle", { id }),
  /** Pospone el recordatorio sin cambiar la hora de la tarea. */
  snooze: (id: string, minutes = 10) => call<Task>("tasks_snooze", { id, minutes }),
  /** Pospone la tarea a un momento conocido (hora local, calculado en Rust). */
  defer: (id: string, preset: DeferPreset) => call<Task>("tasks_defer", { id, preset }),
  /** Borra y devuelve la fila para poder deshacerla. */
  remove: (id: string) => call<Task>("tasks_delete", { id }),
  /** Reinserta una tarea borrada con el mismo id. */
  restore: (task: Task) => call<Task>("tasks_restore", { task }),
  clearCompleted: () => call<number>("tasks_clear_completed"),
};

/* ------------------------------------------------------------------ */
/* Hábitos                                                            */
/* ------------------------------------------------------------------ */

export const habitsApi = {
  list: () => call<HabitWithLogs[]>("habits_list"),
  create: (name: string, color: string, targetPerWeek: number) =>
    call<Habit>("habits_create", { name, color, targetPerWeek }),
  toggleDay: (habitId: string, day: string) =>
    call<boolean>("habits_toggle_day", { habitId, day }),
  archive: (id: string, archived: boolean) =>
    call<void>("habits_archive", { id, archived }),
  remove: (id: string) => call<void>("habits_delete", { id }),
};

/* ------------------------------------------------------------------ */
/* Enfoque                                                            */
/* ------------------------------------------------------------------ */

export const focusApi = {
  list: (limit = 20) => call<FocusSession[]>("focus_sessions_list", { limit }),
  save: (input: {
    label: string;
    durationSeconds: number;
    completed: boolean;
    startedAt: string;
    endedAt: string;
  }) => call<FocusSession>("focus_session_save", { input }),
  stats: () => call<FocusStats>("focus_stats"),
};

/* ------------------------------------------------------------------ */
/* Chat                                                               */
/* ------------------------------------------------------------------ */

export const chatApi = {
  conversations: () => call<Conversation[]>("chat_conversations_list"),
  createConversation: (title: string) =>
    call<Conversation>("chat_conversation_create", { title }),
  renameConversation: (id: string, title: string) =>
    call<Conversation>("chat_conversation_rename", { id, title }),
  deleteConversation: (id: string) => call<void>("chat_conversation_delete", { id }),
  messages: (conversationId: string) =>
    call<ChatMessage[]>("chat_messages_list", { conversationId }),
  deleteMessage: (id: string) => call<void>("chat_message_delete", { id }),
  send: (conversationId: string, content: string) =>
    call<ChatSendResult>("chat_send", { conversationId, content }),
};

/* ------------------------------------------------------------------ */
/* Memoria                                                            */
/* ------------------------------------------------------------------ */

export const memoryApi = {
  list: () => call<Memory[]>("memories_list"),
  add: (content: string, kind = "fact", expiresAt: string | null = null) =>
    call<Memory>("memories_add", { content, kind, expiresAt }),
  update: (id: string, patch: MemoryPatch) =>
    call<Memory>("memories_update", { id, patch }),
  confirm: (id: string) => call<Memory>("memories_confirm", { id }),
  discard: (id: string) => call<void>("memories_discard", { id }),
  remove: (id: string) => call<void>("memories_delete", { id }),
  cleanupExpired: () => call<number>("memories_cleanup_expired"),
  /** Candidatos detectados por la IA después de una respuesta del chat. */
  async onCandidates(
    handler: (event: MemoryCandidateEvent) => void,
  ): Promise<() => void> {
    if (!isDesktop) return () => {};
    const { listen } = await import("@tauri-apps/api/event");
    return listen<MemoryCandidateEvent>("chat://memory-candidates", (event) =>
      handler(event.payload),
    );
  },
};

/* ------------------------------------------------------------------ */
/* Acciones de tareas con IA                                          */
/* ------------------------------------------------------------------ */

export const actionsApi = {
  propose: (text: string) => call<ActionProposal[]>("actions_propose", { text }),
  confirm: (id: string, input?: TaskDraftInput | null) =>
    call<AppliedAction>("actions_confirm", { id, input: input ?? null }),
  dismiss: (id: string) => call<boolean>("actions_dismiss", { id }),
  list: () => call<ActionProposal[]>("actions_list"),
};

/* ------------------------------------------------------------------ */
/* Actividad                                                          */
/* ------------------------------------------------------------------ */

export const activityApi = {
  report: (days = 7) => call<ActivityReport>("activity_report", { days }),
};

/* ------------------------------------------------------------------ */
/* Ajustes / IA                                                       */
/* ------------------------------------------------------------------ */

export const settingsApi = {
  all: () => call<Record<string, string>>("settings_get_all"),
  set: (key: string, value: string) => call<void>("settings_set", { key, value }),
  aiConfig: () => call<AiConfig>("ai_config_get"),
  saveAiConfig: (input: { provider: string; model: string; baseUrl: string }) =>
    call<AiConfig>("ai_config_set", { input }),
  setApiKey: (provider: string, key: string) =>
    call<void>("ai_key_set", { provider, key }),
  clearApiKey: (provider: string) => call<void>("ai_key_clear", { provider }),
  /** Prueba real del proveedor: lista modelos y comprueba uno concreto. */
  testConnection: (model?: string) =>
    call<AiConnectionTest>("ai_test_connection", { model: model ?? null }),
};

/* ------------------------------------------------------------------ */
/* Permisos                                                           */
/* ------------------------------------------------------------------ */

export const permissionsApi = {
  list: () => call<Record<PermissionKey, boolean>>("permissions_list"),
  set: (key: PermissionKey, granted: boolean) =>
    call<void>("permissions_set", { key, granted }),
};

/* ------------------------------------------------------------------ */
/* Voz (dictado y lectura)                                            */
/* ------------------------------------------------------------------ */

export const voiceApi = {
  status: () => call<VoiceStatus>("voice_status"),
  /** Primer clic: empieza a grabar. */
  start: () => call<VoiceStatus>("voice_start"),
  /** Segundo clic: detiene y deja el clip listo para transcribir. */
  stop: () => call<VoiceStatus>("voice_stop"),
  /** Descarta la grabación o el clip pendiente. */
  cancel: () => call<VoiceStatus>("voice_cancel"),
  transcribe: () => call<Transcription>("voice_transcribe"),
  speak: (text: string) => call<void>("voice_speak", { text }),
  stopSpeaking: () => call<void>("voice_stop_speaking"),
  voices: () => call<VoiceOption[]>("voice_voices"),
  async onLevel(handler: (event: VoiceLevelEvent) => void): Promise<() => void> {
    if (!isDesktop) return () => {};
    const { listen } = await import("@tauri-apps/api/event");
    return listen<VoiceLevelEvent>("voice://level", (event) => handler(event.payload));
  },
  async onStopped(handler: (event: VoiceStoppedEvent) => void): Promise<() => void> {
    if (!isDesktop) return () => {};
    const { listen } = await import("@tauri-apps/api/event");
    return listen<VoiceStoppedEvent>("voice://stopped", (event) => handler(event.payload));
  },
  async onError(handler: (event: VoiceErrorEvent) => void): Promise<() => void> {
    if (!isDesktop) return () => {};
    const { listen } = await import("@tauri-apps/api/event");
    return listen<VoiceErrorEvent>("voice://error", (event) => handler(event.payload));
  },
  async onSpeechEnded(handler: (event: SpeechEndedEvent) => void): Promise<() => void> {
    if (!isDesktop) return () => {};
    const { listen } = await import("@tauri-apps/api/event");
    return listen<SpeechEndedEvent>("voice://speech-ended", (event) => handler(event.payload));
  },
};

/* ------------------------------------------------------------------ */
/* Mi PC                                                              */
/* ------------------------------------------------------------------ */

export const pcApi = {
  systemInfo: () => call<SystemInfo>("pc_system_info"),
  roots: () => call<DirectoryRoot[]>("pc_roots"),
  listDir: (path?: string) => call<DirListing>("pc_list_dir", { path: path ?? null }),
  openPath: (path: string) => call<void>("pc_open_path", { path }),
  apps: () => call<LaunchApp[]>("pc_apps_list"),
  launchApp: (path: string) => call<void>("pc_launch_app", { path }),
};

/* ------------------------------------------------------------------ */
/* Ventana                                                            */
/* ------------------------------------------------------------------ */

export async function setAutostart(enabled: boolean): Promise<void> {
  if (!isDesktop) {
    throw new AppError(
      "NOT_DESKTOP",
      "El inicio automático solo está disponible en la aplicación de escritorio.",
    );
  }
  const { enable, disable } = await import("@tauri-apps/plugin-autostart");
  if (enabled) await enable();
  else await disable();
}

export async function getAutostart(): Promise<boolean> {
  if (!isDesktop) return false;
  const { isEnabled } = await import("@tauri-apps/plugin-autostart");
  return isEnabled();
}

export async function minimizeWindow(): Promise<void> {
  if (!isDesktop) return;
  const { getCurrentWindow } = await import("@tauri-apps/api/window");
  await getCurrentWindow().minimize();
}

export async function toggleMaximizeWindow(): Promise<void> {
  if (!isDesktop) return;
  const { getCurrentWindow } = await import("@tauri-apps/api/window");
  await getCurrentWindow().toggleMaximize();
}

export async function closeWindow(): Promise<void> {
  if (!isDesktop) return;
  const { getCurrentWindow } = await import("@tauri-apps/api/window");
  await getCurrentWindow().close();
}

/* ------------------------------------------------------------------ */
/* Isla                                                               */
/* ------------------------------------------------------------------ */

export const islandApi = {
  /** Clic en la isla: restaura y enfoca la ventana principal. */
  async restoreMain(): Promise<void> {
    if (!isDesktop) return;
    await call<void>("island_restore_main");
  },
  /** Salida completa: cierra isla y ventana principal y termina el proceso. */
  async exit(): Promise<void> {
    if (!isDesktop) return;
    await call<void>("app_exit");
  },
  /** Muestra la isla si está habilitada en Ajustes. */
  async show(): Promise<void> {
    if (!isDesktop) return;
    await call<void>("island_show");
  },
  /** Cambia el tamaño/estado: compacta, aviso o expandida. */
  async setMode(mode: IslandMode): Promise<void> {
    if (!isDesktop) return;
    await call<void>("island_set_mode", { mode });
  },
  /** Arrastre: desplaza la isla un delta en píxeles lógicos. */
  async dragBy(dx: number, dy: number): Promise<void> {
    if (!isDesktop) return;
    await call<void>("island_drag_by", { dx, dy });
  },
  /** Fin del arrastre: ajusta a la pantalla y guarda la posición. */
  async dragEnd(): Promise<void> {
    if (!isDesktop) return;
    await call<void>("island_drag_end");
  },
  /** Siguiente aviso pendiente (bienvenida, tareas, hábitos). */
  async nextNotice(): Promise<IslandNotice | null> {
    if (!isDesktop) return null;
    return call<IslandNotice | null>("island_next_notice");
  },
  /** Avisos que llegan mientras la isla ya está abierta (por ejemplo, IA). */
  async onNotice(handler: (notice: IslandNotice) => void): Promise<() => void> {
    if (!isDesktop) return () => {};
    const { listen } = await import("@tauri-apps/api/event");
    return listen<IslandNotice>("island://notify", (event) => handler(event.payload));
  },
  /** Abre la ventana principal en una vista concreta desde un aviso. */
  async openView(view: string): Promise<void> {
    if (!isDesktop) return;
    await call<void>("island_open_view", { view });
  },
};

/** Navegación ordenada por la isla u otra ventana. */
export async function onAppNavigate(
  handler: (view: string) => void,
): Promise<() => void> {
  if (!isDesktop) return () => {};
  const { listen } = await import("@tauri-apps/api/event");
  return listen<string>("app://navigate", (event) => handler(event.payload));
}

/** Atajo global `Ctrl+Shift+Space`: prepara una tarea nueva. */
export async function onQuickTask(handler: () => void): Promise<() => void> {
  if (!isDesktop) return () => {};
  const { listen } = await import("@tauri-apps/api/event");
  return listen("app://quick-task", () => handler());
}

/* ------------------------------------------------------------------ */
/* Expresiones de Drako                                                */
/* ------------------------------------------------------------------ */

export const drakoApi = {
  /** Publica el estado a las dos ventanas (principal e isla). */
  publish: (event: DrakoMoodEvent) => call<void>("drako_mood", { event }),
  async onMood(handler: (event: DrakoMoodEvent) => void): Promise<() => void> {
    if (!isDesktop) return () => {};
    const { listen } = await import("@tauri-apps/api/event");
    return listen<DrakoMoodEvent>("drako://mood", (event) => handler(event.payload));
  },
};

/* ------------------------------------------------------------------ */
/* Búsqueda global                                                     */
/* ------------------------------------------------------------------ */

export const searchApi = {
  all: (query: string) => call<SearchResults>("search_all", { query }),
};

/* ------------------------------------------------------------------ */
/* Registro de acciones sobre Windows                                  */
/* ------------------------------------------------------------------ */

export const auditApi = {
  /** Las últimas 100 acciones, de la más reciente a la más antigua. */
  list: () => call<ActionLogEntry[]>("audit_list"),
  /** Borra todo el registro y devuelve cuántas entradas había. */
  clear: () => call<number>("audit_clear"),
};

/* ------------------------------------------------------------------ */
/* Copias de seguridad locales                                         */
/* ------------------------------------------------------------------ */

export const backupApi = {
  /** Copias existentes, de la más reciente a la más antigua. */
  list: () => call<BackupEntry[]>("db_backup_list"),
  /** Crea una copia consistente y devuelve su ficha. */
  create: () => call<BackupEntry>("db_backup_create"),
  /** Restaura una copia y devuelve la copia de seguridad del estado previo. */
  restore: (path: string) => call<BackupRestoreResult>("db_backup_restore", { path }),
  remove: (path: string) => call<void>("db_backup_delete", { path }),
  /** Abre la carpeta de copias en el Explorador. */
  reveal: () => call<void>("db_backup_reveal"),
};

/* ------------------------------------------------------------------ */
/* Atajos globales                                                     */
/* ------------------------------------------------------------------ */

export const shortcutApi = {
  /** Indica si el atajo se pudo registrar (puede estar ocupado). */
  status: () => call<ShortcutStatus>("shortcut_status"),
};

/* ================================================================== */
/* Backend de navegador (solo desarrollo de UI)                        */
/* ================================================================== */

interface BrowserDb {
  tasks: Task[];
  habits: Habit[];
  habitLogs: { habitId: string; day: string }[];
  focus: FocusSession[];
  conversations: Conversation[];
  messages: ChatMessage[];
  memories: Memory[];
  settings: Record<string, string>;
  permissions: Record<string, boolean>;
}

const STORAGE_KEY = "drako.browser.db.v1";

const PERMISSION_DEFAULTS: Record<PermissionKey, boolean> = {
  "pc.system_info": true,
  "pc.read_files": false,
  "pc.open_paths": false,
  "pc.launch_apps": false,
  "pc.microphone": false,
  "actions.without_confirmation": false,
};

const SETTINGS_DEFAULTS: Record<string, string> = {
  "ai.provider": "none",
  "ai.model": "",
  "ai.baseUrl": "https://api.openai.com/v1",
  "ai.memoryExtraction": "1",
  "ui.density": "comfortable",
  "island.enabled": "1",
  "island.digest.enabled": "1",
  "reminders.enabled": "1",
  "app.closeBehavior": "keep-island",
  "voice.tts.enabled": "0",
  "voice.tts.voice": "",
  "voice.maxSeconds": "60",
};

function uid(): string {
  return crypto.randomUUID();
}

function nowIso(): string {
  return new Date().toISOString();
}

/** Minúsculas y sin acentos, para que el mock se parezca a FTS5. */
function normalizeSearch(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
}

function normalizeTask(raw: Task): Task {
  return { ...raw, dueTime: raw.dueTime ?? null, source: raw.source ?? "manual" };
}

function normalizeMemory(raw: Memory): Memory {
  return {
    ...raw,
    source: raw.source ?? "manual",
    sourceRef: raw.sourceRef ?? null,
    status: raw.status ?? "confirmed",
    confidence: raw.confidence ?? null,
    expiresAt: raw.expiresAt ?? null,
    expired: raw.expired ?? false,
    updatedAt: raw.updatedAt ?? raw.createdAt,
  };
}

function loadDb(): BrowserDb {
  const raw = localStorage.getItem(STORAGE_KEY);
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as Partial<BrowserDb>;
      return {
        tasks: (parsed.tasks ?? []).map(normalizeTask),
        habits: parsed.habits ?? [],
        habitLogs: parsed.habitLogs ?? [],
        focus: parsed.focus ?? [],
        conversations: parsed.conversations ?? [],
        messages: parsed.messages ?? [],
        memories: (parsed.memories ?? []).map(normalizeMemory),
        settings: { ...SETTINGS_DEFAULTS, ...(parsed.settings ?? {}) },
        permissions: { ...PERMISSION_DEFAULTS, ...(parsed.permissions ?? {}) },
      };
    } catch {
      /* datos corruptos: se reinicia el almacén de desarrollo */
    }
  }
  return {
    tasks: [],
    habits: [],
    habitLogs: [],
    focus: [],
    conversations: [],
    messages: [],
    memories: [],
    settings: { ...SETTINGS_DEFAULTS },
    permissions: { ...PERMISSION_DEFAULTS },
  };
}

let db: BrowserDb | null = null;

function getDb(): BrowserDb {
  if (!db) db = loadDb();
  return db;
}

function persist(): void {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(getDb()));
}

async function browserBackend<T>(cmd: string, args: Record<string, unknown>): Promise<T> {
  const d = getDb();
  const as = <R>(value: R) => value as unknown as T;

  switch (cmd) {
    case "tasks_list":
      return as(
        [...d.tasks].sort((a, b) => {
          if (a.status !== b.status) return a.status === "done" ? 1 : -1;
          if (a.priority !== b.priority) return b.priority - a.priority;
          return a.createdAt < b.createdAt ? 1 : -1;
        }),
      );
    case "tasks_create": {
      const input = args.input as NewTask;
      const task: Task = {
        id: uid(),
        title: input.title,
        notes: input.notes ?? null,
        status: "pending",
        priority: input.priority ?? 1,
        dueDate: input.dueDate ?? null,
        dueTime: input.dueTime ?? null,
        source: "manual",
        createdAt: nowIso(),
        updatedAt: nowIso(),
        completedAt: null,
      };
      d.tasks.push(task);
      persist();
      return as(task);
    }
    case "tasks_toggle": {
      const task = d.tasks.find((t) => t.id === args.id);
      if (!task) throw new AppError("NOT_FOUND", "Tarea no encontrada");
      task.status = task.status === "done" ? "pending" : "done";
      task.completedAt = task.status === "done" ? nowIso() : null;
      task.updatedAt = nowIso();
      persist();
      return as(task);
    }
    case "tasks_update": {
      const task = d.tasks.find((t) => t.id === args.id);
      if (!task) throw new AppError("NOT_FOUND", "Tarea no encontrada");
      const patch = args.patch as Partial<NewTask>;
      Object.assign(task, patch, { updatedAt: nowIso() });
      persist();
      return as(task);
    }
    case "tasks_snooze": {
      const task = d.tasks.find((t) => t.id === args.id);
      if (!task) throw new AppError("NOT_FOUND", "Tarea no encontrada");
      if (!task.dueTime) throw new AppError("INVALID", "La tarea no tiene recordatorio.");
      task.updatedAt = nowIso();
      persist();
      return as(task);
    }
    case "tasks_delete": {
      const task = d.tasks.find((t) => t.id === args.id);
      if (!task) throw new AppError("NOT_FOUND", "Tarea no encontrada");
      d.tasks = d.tasks.filter((t) => t.id !== args.id);
      persist();
      return as(task);
    }
    case "tasks_restore": {
      const task = args.task as Task;
      if (!d.tasks.some((t) => t.id === task.id)) d.tasks.push(task);
      persist();
      return as(d.tasks.find((t) => t.id === task.id));
    }
    case "tasks_defer": {
      const task = d.tasks.find((t) => t.id === args.id);
      if (!task) throw new AppError("NOT_FOUND", "Tarea no encontrada");

      const preset = String(args.preset);
      const now = new Date();
      const target = new Date(now);
      if (preset === "hour") {
        target.setHours(target.getHours() + 1);
      } else if (preset === "tonight") {
        target.setHours(20, 0, 0, 0);
        if (target <= now) target.setDate(target.getDate() + 1);
      } else if (preset === "tomorrow") {
        target.setDate(target.getDate() + 1);
        target.setHours(9, 0, 0, 0);
      } else if (preset === "weekend") {
        target.setDate(target.getDate() + ((6 - target.getDay() + 7) % 7));
        target.setHours(10, 0, 0, 0);
        if (target <= now) target.setDate(target.getDate() + (target.getDay() === 6 ? 1 : 7));
      } else {
        throw new AppError("INVALID", "Posposición no válida");
      }

      const pad = (value: number) => String(value).padStart(2, "0");
      task.dueDate = `${target.getFullYear()}-${pad(target.getMonth() + 1)}-${pad(target.getDate())}`;
      task.dueTime = `${pad(target.getHours())}:${pad(target.getMinutes())}`;
      task.updatedAt = nowIso();
      persist();
      return as(task);
    }
    case "tasks_clear_completed": {
      const before = d.tasks.length;
      d.tasks = d.tasks.filter((t) => t.status !== "done");
      persist();
      return as(before - d.tasks.length);
    }
    case "habits_list": {
      return as(
        d.habits
          .filter((h) => !h.archived)
          .map((h) => {
            const logs = d.habitLogs.filter((l) => l.habitId === h.id).map((l) => l.day);
            return { ...h, logs, streak: computeStreak(logs) };
          }),
      );
    }
    case "habits_create": {
      const habit: Habit = {
        id: uid(),
        name: String(args.name),
        color: String(args.color),
        targetPerWeek: Number(args.targetPerWeek ?? 7),
        archived: false,
        createdAt: nowIso(),
      };
      d.habits.push(habit);
      persist();
      return as(habit);
    }
    case "habits_toggle_day": {
      const habitId = String(args.habitId);
      const day = String(args.day);
      const index = d.habitLogs.findIndex((l) => l.habitId === habitId && l.day === day);
      if (index >= 0) {
        d.habitLogs.splice(index, 1);
        persist();
        return as(false);
      }
      d.habitLogs.push({ habitId, day });
      persist();
      return as(true);
    }
    case "habits_archive": {
      const habit = d.habits.find((h) => h.id === args.id);
      if (habit) habit.archived = Boolean(args.archived);
      persist();
      return as(undefined);
    }
    case "habits_delete": {
      d.habits = d.habits.filter((h) => h.id !== args.id);
      d.habitLogs = d.habitLogs.filter((l) => l.habitId !== args.id);
      persist();
      return as(undefined);
    }
    case "focus_sessions_list":
      return as([...d.focus].sort((a, b) => (a.startedAt < b.startedAt ? 1 : -1)).slice(0, Number(args.limit ?? 20)));
    case "focus_session_save": {
      const input = args.input as Omit<FocusSession, "id">;
      const session: FocusSession = { id: uid(), ...input };
      d.focus.push(session);
      persist();
      return as(session);
    }
    case "focus_stats": {
      const today = todayKey();
      const weekStart = new Date();
      weekStart.setDate(weekStart.getDate() - ((weekStart.getDay() + 6) % 7));
      weekStart.setHours(0, 0, 0, 0);
      const todaySeconds = d.focus
        .filter((s) => toDayKey(new Date(s.startedAt)) === today)
        .reduce((acc, s) => acc + s.durationSeconds, 0);
      const weekSeconds = d.focus
        .filter((s) => new Date(s.startedAt).getTime() >= weekStart.getTime())
        .reduce((acc, s) => acc + s.durationSeconds, 0);
      return as({
        todaySeconds,
        weekSeconds,
        totalSessions: d.focus.length,
        completedSessions: d.focus.filter((s) => s.completed).length,
      });
    }
    case "chat_conversations_list":
      return as([...d.conversations].sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1)));
    case "chat_conversation_create": {
      const conversation: Conversation = {
        id: uid(),
        title: String(args.title || "Nueva conversación"),
        createdAt: nowIso(),
        updatedAt: nowIso(),
      };
      d.conversations.push(conversation);
      persist();
      return as(conversation);
    }
    case "chat_conversation_rename": {
      const conversation = d.conversations.find((c) => c.id === args.id);
      if (!conversation) throw new AppError("NOT_FOUND", "Conversación no encontrada");
      conversation.title = String(args.title);
      conversation.updatedAt = nowIso();
      persist();
      return as(conversation);
    }
    case "chat_conversation_delete": {
      d.conversations = d.conversations.filter((c) => c.id !== args.id);
      d.messages = d.messages.filter((m) => m.conversationId !== args.id);
      persist();
      return as(undefined);
    }
    case "chat_messages_list":
      return as(
        d.messages
          .filter((m) => m.conversationId === args.conversationId)
          .sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1)),
      );
    case "chat_message_delete": {
      d.messages = d.messages.filter((m) => m.id !== args.id);
      persist();
      return as(undefined);
    }
    case "chat_send":
      throw new AppError(
        "NO_PROVIDER",
        "La IA necesita el backend de escritorio y una clave de API configurada.",
      );
    case "memories_list": {
      const today = todayKey();
      return as(
        [...d.memories]
          .map((memory) => ({
            ...memory,
            expired:
              memory.kind === "temporary" &&
              memory.expiresAt !== null &&
              memory.expiresAt < today,
          }))
          .sort((a, b) => {
            if (a.status !== b.status) return a.status === "pending" ? -1 : 1;
            return a.updatedAt < b.updatedAt ? 1 : -1;
          }),
      );
    }
    case "memories_add": {
      const memory: Memory = {
        id: uid(),
        kind: String(args.kind ?? "fact"),
        content: String(args.content),
        source: "manual",
        sourceRef: null,
        status: "confirmed",
        confidence: null,
        expiresAt: (args.expiresAt as string | null) ?? null,
        expired: false,
        createdAt: nowIso(),
        updatedAt: nowIso(),
      };
      d.memories.push(memory);
      persist();
      return as(memory);
    }
    case "memories_update": {
      const memory = d.memories.find((m) => m.id === args.id);
      if (!memory) throw new AppError("NOT_FOUND", "Memoria no encontrada");
      const patch = args.patch as MemoryPatch;
      if (patch.content !== undefined) memory.content = patch.content;
      if (patch.kind !== undefined) memory.kind = patch.kind;
      if (patch.clearExpiresAt) memory.expiresAt = null;
      else if (patch.expiresAt !== undefined) memory.expiresAt = patch.expiresAt;
      memory.updatedAt = nowIso();
      persist();
      return as(memory);
    }
    case "memories_confirm": {
      const memory = d.memories.find((m) => m.id === args.id);
      if (!memory) throw new AppError("NOT_FOUND", "Memoria no encontrada");
      memory.status = "confirmed";
      memory.updatedAt = nowIso();
      persist();
      return as(memory);
    }
    case "memories_discard": {
      d.memories = d.memories.filter(
        (m) => m.id !== args.id || m.status !== "pending",
      );
      persist();
      return as(undefined);
    }
    case "memories_delete": {
      d.memories = d.memories.filter((m) => m.id !== args.id);
      persist();
      return as(undefined);
    }
    case "memories_cleanup_expired": {
      const today = todayKey();
      const before = d.memories.length;
      d.memories = d.memories.filter(
        (m) =>
          !(
            m.kind === "temporary" &&
            m.expiresAt !== null &&
            m.expiresAt < today
          ),
      );
      persist();
      return as(before - d.memories.length);
    }
    case "actions_propose":
      throw new AppError(
        "NO_PROVIDER",
        "Las propuestas de tareas necesitan la app de escritorio y una clave de API.",
      );
    case "actions_confirm":
    case "actions_dismiss":
    case "actions_list":
      throw new AppError(
        "NOT_DESKTOP",
        "Las acciones de tareas requieren la aplicación de escritorio.",
      );
    case "activity_report": {
      const days = Number(args.days ?? 7);
      const to = todayKey();
      const fromDate = new Date();
      fromDate.setDate(fromDate.getDate() - (days - 1));
      const from = toDayKey(fromDate);
      const daily = Array.from({ length: days }, (_, offset) => {
        const date = new Date(fromDate);
        date.setDate(date.getDate() + offset);
        return {
          day: toDayKey(date),
          tasksCompleted: 0,
          focusSeconds: 0,
          habitsCompleted: 0,
        };
      });
      const indexOf = (iso: string) => {
        const day = toDayKey(new Date(iso));
        return daily.findIndex((item) => item.day === day);
      };
      let completed = 0;
      let pending = 0;
      let overdue = 0;
      for (const task of d.tasks) {
        if (task.completedAt && indexOf(task.completedAt) >= 0) {
          completed += 1;
          daily[indexOf(task.completedAt)]!.tasksCompleted += 1;
        }
        if (task.status === "pending") {
          pending += 1;
          if (task.dueDate && task.dueDate < to) overdue += 1;
        }
      }
      const focusByDay = new Map<string, number>();
      let focusSeconds = 0;
      let focusSessions = 0;
      let completedSessions = 0;
      for (const session of d.focus) {
        const index = indexOf(session.startedAt);
        if (index < 0) continue;
        focusSeconds += session.durationSeconds;
        focusSessions += 1;
        if (session.completed) completedSessions += 1;
        daily[index]!.focusSeconds += session.durationSeconds;
        focusByDay.set(daily[index]!.day, daily[index]!.focusSeconds);
      }
      const habits = d.habits
        .filter((habit) => !habit.archived)
        .map((habit) => {
          const logs = d.habitLogs
            .filter((log) => log.habitId === habit.id)
            .map((log) => log.day);
          let daysCompleted = 0;
          for (const day of logs) {
            const index = daily.findIndex((item) => item.day === day);
            if (index >= 0) {
              daysCompleted += 1;
              daily[index]!.habitsCompleted += 1;
            }
          }
          return {
            id: habit.id,
            name: habit.name,
            color: habit.color,
            targetPerWeek: habit.targetPerWeek,
            daysCompleted,
            daysInRange: days,
            rate: Math.round((daysCompleted / days) * 1000) / 10,
            streak: computeStreak(logs),
          };
        });
      const created = d.tasks.filter(
        (task) =>
          toDayKey(new Date(task.createdAt)) >= from &&
          toDayKey(new Date(task.createdAt)) <= to,
      ).length;
      return as({
        from,
        to,
        days,
        tasks: { created, completed, pending, overdue },
        habits,
        focus: {
          totalSeconds: focusSeconds,
          sessions: focusSessions,
          completedSessions,
          byDay: daily.map((item) => ({
            day: item.day,
            value: focusByDay.get(item.day) ?? 0,
          })),
        },
        daily,
      });
    }
    case "settings_get_all":
      return as({ ...d.settings });
    case "settings_set":
      d.settings[String(args.key)] = String(args.value);
      persist();
      return as(undefined);
    case "island_show":
    case "island_hide":
    case "island_set_mode":
      return as(undefined);
    case "island_next_notice":
      return as(null);
    case "ai_config_get":
      return as({
        provider: d.settings["ai.provider"] ?? "none",
        model: d.settings["ai.model"] ?? "",
        baseUrl: d.settings["ai.baseUrl"] ?? "https://api.openai.com/v1",
        hasKey: false,
      });
    case "ai_config_set": {
      const input = args.input as { provider: string; model: string; baseUrl: string };
      d.settings["ai.provider"] = input.provider;
      d.settings["ai.model"] = input.model;
      d.settings["ai.baseUrl"] = input.baseUrl;
      persist();
      return as({ ...input, hasKey: false });
    }
    case "ai_key_set":
      throw new AppError(
        "NOT_DESKTOP",
        "Las claves de API solo pueden guardarse en el Administrador de credenciales de Windows (app de escritorio).",
      );
    case "ai_key_clear":
      return as(undefined);
    case "ai_test_connection":
      throw new AppError(
        "NOT_DESKTOP",
        "Probar la conexión con el proveedor necesita la aplicación de escritorio.",
      );
    case "permissions_list":
      return as({ ...d.permissions });
    case "permissions_set":
      d.permissions[String(args.key) as PermissionKey] = Boolean(args.granted);
      persist();
      return as(undefined);
    case "voice_status":
      return as({
        phase: "idle",
        elapsedMs: 0,
        maxSeconds: 60,
        hasClip: false,
        session: 0,
      });
    case "voice_voices":
      return as([] as VoiceOption[]);
    case "voice_start":
    case "voice_stop":
    case "voice_cancel":
    case "voice_transcribe":
    case "voice_speak":
    case "voice_stop_speaking":
      throw new AppError(
        "NOT_DESKTOP",
        "El dictado y la lectura en voz alta necesitan la aplicación de escritorio.",
      );
    case "pc_system_info":
      return as({
        os: navigator.platform,
        osVersion: "Vista previa en navegador",
        hostname: "navegador",
        cpuCount: navigator.hardwareConcurrency || 0,
        totalMemoryGb: 0,
        freeMemoryGb: 0,
        appVersion: "0.1.0",
        dbPath: "localStorage",
        dataDir: "localStorage",
        uptimeSeconds: Math.round(performance.now() / 1000),
      });
    case "pc_roots":
      return as([{ label: "Sin acceso", path: "Requiere la app de escritorio" }]);
    case "pc_list_dir":
      throw new AppError("NOT_DESKTOP", "El explorador de archivos requiere la app de escritorio.");
    case "pc_apps_list":
      return as([] as LaunchApp[]);
    case "pc_launch_app":
      throw new AppError("NOT_DESKTOP", "Iniciar aplicaciones requiere la app de escritorio.");
    case "pc_open_path":
      throw new AppError("NOT_DESKTOP", "Abrir rutas requiere la app de escritorio.");
    case "audit_list":
      return as([] as ActionLogEntry[]);
    case "audit_clear":
      return as(0);
    case "db_backup_list":
      return as([] as BackupEntry[]);
    case "db_backup_create":
      throw new AppError("NOT_DESKTOP", "Las copias requieren la app de escritorio.");
    case "db_backup_delete":
      throw new AppError("NOT_DESKTOP", "Las copias requieren la app de escritorio.");
    case "db_backup_reveal":
      throw new AppError("NOT_DESKTOP", "Abrir la carpeta de copias requiere la app de escritorio.");
    case "shortcut_status":
      return as({ accelerator: "Ctrl+Shift+Space", available: false } as ShortcutStatus);
    case "drako_mood":
      return as(undefined);
    case "search_all": {
      const query = String(args.query ?? "").trim();
      const empty: SearchResults = { tasks: [], habits: [], memories: [], messages: [] };
      if (query.length < 2) return as(empty);

      const terms = normalizeSearch(query).split(/\s+/).filter(Boolean);
      const matches = (text: string) => {
        const hay = normalizeSearch(text);
        return terms.every((term) => hay.includes(term));
      };
      const limit = 6;

      return as({
        tasks: d.tasks
          .filter((task) => matches(`${task.title} ${task.notes ?? ""}`))
          .slice(0, limit)
          .map(({ id, title, status, dueDate, dueTime }) => ({
            id,
            title,
            status,
            dueDate,
            dueTime,
          })),
        habits: d.habits
          .filter((habit) => matches(habit.name))
          .slice(0, limit)
          .map(({ id, name, archived }) => ({ id, name, archived })),
        memories: d.memories
          .filter((memory) => matches(memory.content))
          .slice(0, limit)
          .map(({ id, content, kind }) => ({ id, content, kind })),
        messages: d.messages
          .filter((message) => matches(message.content))
          .slice(0, limit)
          .map((message) => ({
            id: message.id,
            conversationId: message.conversationId,
            conversationTitle:
              d.conversations.find((c) => c.id === message.conversationId)?.title ?? "",
            content: message.content,
            role: message.role,
            createdAt: message.createdAt,
          })),
      });
    }
    default:
      throw new AppError("UNKNOWN_COMMAND", `Comando no soportado: ${cmd}`);
  }
}
