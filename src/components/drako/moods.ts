/** Expresiones aprobadas del paquete de identidad de Drako. */
export const DRAKO_MOODS = [
  "neutral",
  "happy",
  "focused",
  "thinking",
  "sleepy",
  "overheated",
  "thirsty",
  "surprised",
  "celebrating",
  "curious",
  "processing",
  "alert",
] as const;

export type DrakoMood = (typeof DRAKO_MOODS)[number];

export const MOOD_LABEL: Record<DrakoMood, string> = {
  neutral: "neutral",
  happy: "feliz",
  focused: "concentrado",
  thinking: "pensando",
  sleepy: "dormido",
  overheated: "acalorado",
  thirsty: "con sed",
  surprised: "sorprendido",
  celebrating: "celebrando",
  curious: "curioso",
  processing: "procesando",
  alert: "alerta",
};

/**
 * Capas del estado. Lo transitorio manda sobre lo ambiental: si Drako está
 * hablando, una reacción corta no le cambia la cara hasta que termine.
 */
export const MOOD_PRIORITY = {
  ambient: 2,
  reaction: 3,
  live: 4,
} as const;

/** Estado resuelto que consumen todas las caras de la app. */
export interface LiveMood {
  mood: DrakoMood;
  priority: number;
  /** Origen del estado (`chat`, `voice`, `tts`, `reaction`, `ambient`…). */
  source: string;
  /** Nivel de voz 0..1 mientras escucha; 0 en el resto de estados. */
  level: number;
}

export function isDrakoMood(value: string): value is DrakoMood {
  return (DRAKO_MOODS as readonly string[]).includes(value);
}
