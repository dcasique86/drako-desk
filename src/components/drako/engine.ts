import { useEffect, useSyncExternalStore } from "react";
import { drakoApi, isDesktop } from "@/lib/bridge";
import type { DrakoMoodEvent } from "@/lib/types";
import { isDrakoMood, MOOD_PRIORITY, type DrakoMood, type LiveMood } from "./moods";

/**
 * Motor de expresiones de Drako.
 *
 * Cada origen (chat, voz, tareas, ambiente) mantiene como mucho un estado.
 * Se resuelve por prioridad y, a igual prioridad, gana el más reciente. La
 * ventana principal publica los cambios y la isla los recibe por
 * `drako://mood`: las dos ventanas son webviews distintas.
 */

interface Entry {
  mood: DrakoMood;
  priority: number;
  level: number;
  at: number;
  seq: number;
  expiresAt: number | null;
  timer?: number;
}

const entries = new Map<string, Entry>();
const listeners = new Set<() => void>();
let seq = 0;
let snapshot: LiveMood | null = null;
let initialized = false;

function resolve(): LiveMood | null {
  const now = Date.now();
  let best: Entry | null = null;
  let bestSource = "";
  for (const [source, entry] of entries) {
    // Un temporizador puede llegar tarde si la ventana está oculta; el
    // vencimiento se comprueba también aquí para no mostrar una cara vieja.
    if (entry.expiresAt !== null && entry.expiresAt <= now) continue;
    if (!best || entry.priority > best.priority) {
      best = entry;
      bestSource = source;
    } else if (entry.priority === best.priority && entry.at > best.at) {
      best = entry;
      bestSource = source;
    }
  }
  return best
    ? { mood: best.mood, priority: best.priority, source: bestSource, level: best.level }
    : null;
}

function notify() {
  const next = resolve();
  if (
    next?.mood === snapshot?.mood &&
    next?.priority === snapshot?.priority &&
    next?.source === snapshot?.source &&
    next?.level === snapshot?.level
  ) {
    return;
  }
  snapshot = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function getSnapshot(): LiveMood | null {
  return snapshot;
}

function scheduleExpiry(source: string, expiresAt: number | null) {
  if (!expiresAt) return;
  const entry = entries.get(source);
  if (!entry) return;
  entry.timer = window.setTimeout(
    () => {
      // Solo caduca si nadie lo ha reemplazado mientras tanto.
      if (entries.get(source) === entry) {
        entries.delete(source);
        notify();
      }
    },
    Math.max(0, expiresAt - Date.now()),
  );
}

function publish(source: string, entry: Entry) {
  if (!isDesktop) return;
  const event: DrakoMoodEvent = {
    mood: entry.mood,
    priority: entry.priority,
    level: entry.level,
    source,
    seq: entry.seq,
    at: entry.at,
    ttlMs: entry.expiresAt ? entry.expiresAt - entry.at : 0,
  };
  void drakoApi.publish(event).catch(() => undefined);
}

function apply(source: string, mood: DrakoMood, priority: number, ttlMs: number, level: number) {
  const previous = entries.get(source);
  if (previous?.timer !== undefined) window.clearTimeout(previous.timer);

  const at = Date.now();
  const entry: Entry = {
    mood,
    priority,
    level,
    at,
    seq: ++seq,
    expiresAt: ttlMs > 0 ? at + ttlMs : null,
  };
  entries.set(source, entry);
  scheduleExpiry(source, entry.expiresAt);
  notify();
  return entry;
}

/** Fija el estado de un origen. `ttlMs` 0 significa «hasta que se limpie». */
function hold(source: string, mood: DrakoMood, priority: number, ttlMs = 0, level = 0) {
  const entry = apply(source, mood, priority, ttlMs, level);
  publish(source, entry);
}

function clear(source: string) {
  const entry = entries.get(source);
  if (!entry) return;
  if (entry.timer !== undefined) window.clearTimeout(entry.timer);
  entries.delete(source);
  notify();
}

/** Reacción de un solo uso: se va sola y no tapa un estado en curso. */
function react(mood: DrakoMood, ttlMs = 2400) {
  hold("reaction", mood, MOOD_PRIORITY.reaction, ttlMs);
}

/** Nivel 0..1 del micrófono, solo mientras escucha. */
let lastLevelPublish = 0;
function setLevel(value: number) {
  const entry = entries.get("voice");
  if (!entry) return;
  const level = Math.min(1, Math.max(0, value));
  if (entry.level === level) return;
  entry.level = level;
  notify();

  // La isla también late con la voz, pero sin inundar el puente: como mucho
  // ocho envíos por segundo.
  const now = Date.now();
  if (now - lastLevelPublish >= 120) {
    lastLevelPublish = now;
    publish("voice", entry);
  }
}

function applyRemote(event: DrakoMoodEvent) {
  if (!isDrakoMood(event.mood)) return;

  // El eco del propio evento no debe reiniciar temporizadores.
  const previous = entries.get(event.source);
  if (
    previous &&
    (previous.at > event.at || (previous.at === event.at && previous.seq >= event.seq))
  ) {
    return;
  }

  if (previous?.timer !== undefined) window.clearTimeout(previous.timer);
  const entry: Entry = {
    mood: event.mood,
    priority: event.priority,
    level: Math.min(1, Math.max(0, event.level ?? 0)),
    at: event.at,
    seq: event.seq,
    expiresAt: event.ttlMs > 0 ? event.at + event.ttlMs : null,
  };
  entries.set(event.source, entry);
  scheduleExpiry(event.source, entry.expiresAt);
  notify();
}

/**
 * Ambiente: de noche Drako se duerme solo. No se publica porque cada ventana
 * puede calcularlo con su propio reloj.
 */
function startAmbient() {
  const tick = () => {
    const hour = new Date().getHours();
    const sleepy = hour >= 23 || hour < 6;
    if (sleepy) {
      // `apply` y no `hold`: el ambiente no se publica, cada ventana lo
      // calcula con su propio reloj.
      apply("ambient", "sleepy", MOOD_PRIORITY.ambient, 0, 0);
    } else {
      clear("ambient");
    }
  };
  tick();
  window.setInterval(tick, 60_000);
}

function ensureInit() {
  if (initialized || typeof window === "undefined") return;
  initialized = true;
  startAmbient();
  // Al volver a mostrar la ventana, el estado vencido se descarta de inmediato.
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) notify();
  });
  if (!isDesktop) return;
  void drakoApi.onMood(applyRemote).catch(() => undefined);
}

/* ------------------------- Intención del mensaje ------------------------- */

const GREETING = /^(hola|buenas|hey|qué tal|que tal|buenos días|buenos dias|buenas tardes|buenas noches)\b/i;
const COMPLAINT = /no funciona|no sirve|no me hace caso|odio|hart[oa]|frustrad|esto falla|otra vez falla/i;
const WIN = /lo logr[eé]|consegu[ií]|por fin|funcion[oó]|gracias|genial|perfecto/i;
const SAD = /triste|ansiedad|preocupad|me siento mal|deprimid|agobiad/i;
const TECHNICAL = /c[oó]digo|programa|bug|api|funci[oó]n|sql|rust|typescript|react|servidor|configur|compil/i;
const QUESTION = /\?|^(qu[eé]|c[oó]mo|cu[aá]ndo|d[oó]nde|por qu[eé]|qui[eé]n|cu[aá]l)\b/i;

/**
 * Elige la cara con la que Drako responde. Es local y barato: no gasta
 * tokens ni añade latencia, y nunca cambia el texto de la respuesta.
 */
export function moodForMessage(text: string): DrakoMood {
  const value = text.trim();
  if (GREETING.test(value)) return "happy";
  if (COMPLAINT.test(value)) return "alert";
  if (WIN.test(value)) return "celebrating";
  if (SAD.test(value)) return "neutral";
  if (TECHNICAL.test(value)) return "focused";
  if (QUESTION.test(value)) return "curious";
  return "neutral";
}

/** Cuánto dura la cara de respuesta antes de volver al reposo. */
export function reactionMs(mood: DrakoMood): number {
  switch (mood) {
    case "focused":
      return 4000;
    case "neutral":
      return 0;
    default:
      return 2400;
  }
}

export const drakoMood = {
  hold,
  react,
  clear,
  setLevel,
  moodForMessage,
  reactionMs,
  /** Solo para el laboratorio de expresiones. */
  reset() {
    for (const entry of entries.values()) {
      if (entry.timer !== undefined) window.clearTimeout(entry.timer);
    }
    entries.clear();
    notify();
  },
};

export function useDrakoMood(): LiveMood | null {
  const value = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  useEffect(() => {
    ensureInit();
  }, []);
  return value;
}
