import acalorado from "@/assets/drako/drako_acalorado.svg";
import atencion from "@/assets/drako/drako_atencion.svg";
import celebrando from "@/assets/drako/drako_celebrando.svg";
import curioso from "@/assets/drako/drako_curioso.svg";
import dormido from "@/assets/drako/drako_dormido.svg";
import enfoque from "@/assets/drako/drako_enfoque.svg";
import feliz from "@/assets/drako/drako_feliz.svg";
import neutral from "@/assets/drako/drako_neutral.svg";
import pensando from "@/assets/drako/drako_pensando.svg";
import procesando from "@/assets/drako/drako_procesando.svg";
import sed from "@/assets/drako/drako_sed.svg";
import sorpresa from "@/assets/drako/drako_sorpresa.svg";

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

/** Un estado se traduce a uno de los SVG originales, sin redibujarlos. */
const FACE_BY_MOOD: Record<DrakoMood, string> = {
  neutral,
  happy: feliz,
  focused: enfoque,
  thinking: pensando,
  sleepy: dormido,
  overheated: acalorado,
  thirsty: sed,
  surprised: sorpresa,
  celebrating: celebrando,
  curious: curioso,
  processing: procesando,
  alert: atencion,
};

const LABEL_BY_MOOD: Record<DrakoMood, string> = {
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

export interface DrakoFaceProps {
  /** Expresión a mostrar. Si no existe, se usa `neutral`. */
  mood?: DrakoMood;
  /** Ancho de la mascota. Los números se interpretan como píxeles. */
  size?: number | string;
  /** Texto alternativo; por defecto describe la expresión. */
  alt?: string;
  className?: string;
}

/**
 * Mascota de Drako.
 *
 * Usa los SVG aprobados tal cual: se escalan sin pérdida, conservan su
 * proporción (512 × 420) y su fondo transparente.
 */
export function DrakoFace({ mood = "neutral", size = 96, alt, className = "" }: DrakoFaceProps) {
  // Un estado desconocido en tiempo de ejecución siempre cae en `neutral`.
  const resolved: DrakoMood = (FACE_BY_MOOD as Partial<Record<string, string>>)[mood]
    ? mood
    : "neutral";
  const src = FACE_BY_MOOD[resolved] ?? FACE_BY_MOOD.neutral;

  return (
    <img
      src={src}
      alt={alt ?? `Drako, expresión ${LABEL_BY_MOOD[resolved]}`}
      className={`drako-face ${className}`.trim()}
      data-mood={resolved}
      draggable={false}
      style={{ width: size, height: "auto" }}
    />
  );
}
