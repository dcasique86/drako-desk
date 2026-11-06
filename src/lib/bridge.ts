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
  AiConfig,
  ChatMessage,
  ChatSendResult,
  Conversation,
  DirListing,
  DirectoryRoot,
  FocusSession,
  FocusStats,
  Habit,
  HabitWithLogs,
  IslandMode,
  IslandNotice,
  Memory,
  NewTask,
  PermissionKey,
  SystemInfo,
  Task,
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
  update: (id: string, patch: Partial<NewTask>) =>
    call<Task>("tasks_update", { id, patch }),
  toggle: (id: string) => call<Task>("tasks_toggle", { id }),
  remove: (id: string) => call<void>("tasks_delete", { id }),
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
  add: (content: string, kind = "nota") => call<Memory>("memories_add", { content, kind }),
  remove: (id: string) => call<void>("memories_delete", { id }),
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
/* Mi PC                                                              */
/* ------------------------------------------------------------------ */

export const pcApi = {
  systemInfo: () => call<SystemInfo>("pc_system_info"),
  roots: () => call<DirectoryRoot[]>("pc_roots"),
  listDir: (path?: string) => call<DirListing>("pc_list_dir", { path: path ?? null }),
  openPath: (path: string) => call<void>("pc_open_path", { path }),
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
  "actions.without_confirmation": false,
};

function uid(): string {
  return crypto.randomUUID();
}

function nowIso(): string {
  return new Date().toISOString();
}

function loadDb(): BrowserDb {
  const raw = localStorage.getItem(STORAGE_KEY);
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as Partial<BrowserDb>;
      return {
        tasks: parsed.tasks ?? [],
        habits: parsed.habits ?? [],
        habitLogs: parsed.habitLogs ?? [],
        focus: parsed.focus ?? [],
        conversations: parsed.conversations ?? [],
        messages: parsed.messages ?? [],
        memories: parsed.memories ?? [],
        settings: parsed.settings ?? {},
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
    settings: {},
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
    case "tasks_delete": {
      d.tasks = d.tasks.filter((t) => t.id !== args.id);
      persist();
      return as(undefined);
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
    case "memories_list":
      return as([...d.memories].sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1)));
    case "memories_add": {
      const memory: Memory = {
        id: uid(),
        kind: String(args.kind ?? "nota"),
        content: String(args.content),
        createdAt: nowIso(),
      };
      d.memories.push(memory);
      persist();
      return as(memory);
    }
    case "memories_delete": {
      d.memories = d.memories.filter((m) => m.id !== args.id);
      persist();
      return as(undefined);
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
    case "permissions_list":
      return as({ ...d.permissions });
    case "permissions_set":
      d.permissions[String(args.key) as PermissionKey] = Boolean(args.granted);
      persist();
      return as(undefined);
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
    case "pc_open_path":
      throw new AppError("NOT_DESKTOP", "Abrir rutas requiere la app de escritorio.");
    default:
      throw new AppError("UNKNOWN_COMMAND", `Comando no soportado: ${cmd}`);
  }
}
