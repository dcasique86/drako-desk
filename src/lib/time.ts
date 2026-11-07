/**
 * Utilidades de fecha y formato.
 * Todas las fechas de día se manejan como `YYYY-MM-DD` en hora local:
 * nunca se usa `toISOString()` para días, porque desplaza el día según la zona.
 */

const DAY_MS = 86_400_000;

export function toDayKey(date: Date): string {
  const y = date.getFullYear();
  const m = `${date.getMonth() + 1}`.padStart(2, "0");
  const d = `${date.getDate()}`.padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function todayKey(): string {
  return toDayKey(new Date());
}

export function parseDayKey(day: string): Date {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(y ?? 1970, (m ?? 1) - 1, d ?? 1);
}

export function addDays(date: Date, days: number): Date {
  const next = new Date(date);
  next.setDate(next.getDate() + days);
  return next;
}

export function startOfWeek(date: Date): Date {
  // Semana que empieza en lunes
  const d = new Date(date);
  const dow = (d.getDay() + 6) % 7;
  d.setDate(d.getDate() - dow);
  d.setHours(0, 0, 0, 0);
  return d;
}

export function weekDays(reference = new Date()): string[] {
  const start = startOfWeek(reference);
  return Array.from({ length: 7 }, (_, i) => toDayKey(addDays(start, i)));
}

export const WEEKDAY_SHORT = ["L", "M", "X", "J", "V", "S", "D"] as const;
export const WEEKDAY_LONG = [
  "lunes",
  "martes",
  "miércoles",
  "jueves",
  "viernes",
  "sábado",
  "domingo",
] as const;

export function weekdayIndex(day: string): number {
  return (parseDayKey(day).getDay() + 6) % 7;
}

export function formatTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleTimeString("es-ES", { hour: "2-digit", minute: "2-digit" });
}

export function formatDateTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleString("es-ES", {
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/** Fecha completa con día de la semana para fechas propuestas por la IA. */
export function formatFullDate(day: string, time?: string | null): string {
  const date = parseDayKey(day);
  const label = date.toLocaleDateString("es-ES", {
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
  });
  return time ? `${label} · ${time}` : label;
}

export function formatDayLabel(day: string): string {
  const date = parseDayKey(day);
  const today = todayKey();
  const tomorrow = toDayKey(addDays(new Date(), 1));
  if (day === today) return "Hoy";
  if (day === tomorrow) return "Mañana";
  const yesterday = toDayKey(addDays(new Date(), -1));
  if (day === yesterday) return "Ayer";
  return date.toLocaleDateString("es-ES", { day: "numeric", month: "short" });
}

export function formatDuration(seconds: number): string {
  const total = Math.max(0, Math.round(seconds));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  if (h > 0) return `${h}h ${m.toString().padStart(2, "0")}m`;
  if (m > 0) return `${m} min`;
  return `${total}s`;
}

export function formatClock(seconds: number): string {
  const total = Math.max(0, Math.round(seconds));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m.toString().padStart(2, "0")}:${s.toString().padStart(2, "0")}`;
}

export function formatBytes(bytes: number): string {
  if (bytes <= 0) return "—";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const i = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  const value = bytes / 1024 ** i;
  return `${value >= 100 || i === 0 ? Math.round(value) : value.toFixed(1)} ${units[i]}`;
}

export function relativeTime(iso: string): string {
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return "";
  const diff = Date.now() - then;
  const min = Math.round(diff / 60_000);
  if (min < 1) return "ahora";
  if (min < 60) return `hace ${min} min`;
  const hours = Math.round(min / 60);
  if (hours < 24) return `hace ${hours} h`;
  const days = Math.round(hours / 24);
  if (days === 1) return "ayer";
  if (days < 30) return `hace ${days} días`;
  return formatDateTime(iso);
}

export function daysBetween(fromDay: string, toDay: string): number {
  return Math.round((parseDayKey(toDay).getTime() - parseDayKey(fromDay).getTime()) / DAY_MS);
}

/** Racha de días consecutivos que termina hoy o ayer. */
export function computeStreak(logs: string[], reference = todayKey()): number {
  const set = new Set(logs);
  let cursor = parseDayKey(reference);
  if (!set.has(reference)) {
    cursor = addDays(cursor, -1);
    if (!set.has(toDayKey(cursor))) return 0;
  }
  let streak = 0;
  while (set.has(toDayKey(cursor))) {
    streak += 1;
    cursor = addDays(cursor, -1);
  }
  return streak;
}

export function greeting(date = new Date()): string {
  const h = date.getHours();
  if (h < 6) return "Buenas noches";
  if (h < 13) return "Buenos días";
  if (h < 20) return "Buenas tardes";
  return "Buenas noches";
}
