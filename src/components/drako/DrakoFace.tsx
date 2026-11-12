import { useEffect, useMemo, useRef, type CSSProperties } from "react";
import { MOOD_LABEL, isDrakoMood, type DrakoMood } from "./moods";
import {
  ACCENT_BY_MOOD,
  BLINKS,
  EYES_BY_MOOD,
  MOUTH,
  SILHOUETTE,
  type ArtGroup,
} from "./parts";
import { useDrakoMood } from "./engine";
import "./drako-face.css";

export interface DrakoFaceProps {
  /** Expresión base. Si hay un estado vivo de mayor prioridad, manda el vivo. */
  mood?: DrakoMood;
  /** Ancho de la mascota. Los números se interpretan como píxeles. */
  size?: number | string;
  /** Texto alternativo; con `""` la mascota se considera decorativa. */
  alt?: string;
  className?: string;
  /** Ignora el estado global. Solo para el laboratorio de expresiones. */
  forceMood?: DrakoMood;
  /** Fuerza la boca, aunque no haya TTS. Solo para el laboratorio. */
  forceSpeaking?: boolean;
}

/** Las expresiones con prioridad mayor que la base (1) la sustituyen. */
const BASE_PRIORITY = 1;

function renderGroup(group: ArtGroup, className: string) {
  return (
    <g
      className={className}
      fill={group.fill ?? "none"}
      stroke={group.stroke ?? "none"}
      strokeWidth={group.strokeWidth}
      strokeLinecap={group.strokeLinecap}
      strokeLinejoin={group.strokeLinejoin}
    >
      {group.parts.map((part, index) =>
        part.tag === "ellipse" ? (
          <ellipse key={index} cx={part.cx} cy={part.cy} rx={part.rx} ry={part.ry} />
        ) : (
          <path key={index} d={part.d} />
        ),
      )}
    </g>
  );
}

/**
 * Mascota de Drako.
 *
 * SVG en línea con capas: silueta, ojos, acento y boca. Las capas permiten
 * parpadear, mirar y hablar sin redibujar la cara. El estado vivo llega del
 * motor compartido, así que todas las caras de la app respiran a la vez.
 */
export function DrakoFace({
  mood = "neutral",
  size = 96,
  alt,
  className = "",
  forceMood,
  forceSpeaking,
}: DrakoFaceProps) {
  const live = useDrakoMood();
  const ref = useRef<SVGSVGElement>(null);

  // Un desfase negativo hace que cada instancia empiece en un punto distinto
  // del ciclo: no parpadean todas a la vez.
  const blinkDelay = useMemo(() => -Math.random() * 6.2, []);

  const base: DrakoMood = isDrakoMood(mood) ? mood : "neutral";
  const forced = forceMood && isDrakoMood(forceMood) ? forceMood : undefined;
  const active: DrakoMood = forced ?? (live && live.priority > BASE_PRIORITY ? live.mood : base);

  const talking = forceSpeaking ?? (live?.priority === 4 && live.source === "tts");
  const listening = live?.priority === 4 && live.source === "voice";
  const level = listening ? (live?.level ?? 0) : 0;
  const reaction = live?.priority === 3 && live.source === "reaction" ? live.mood : undefined;

  // La mirada sigue al puntero. Es un solo listener por cara y solo escribe
  // dos variables CSS, así que no hay trabajo por fotograma en React.
  useEffect(() => {
    const node = ref.current;
    if (!node || typeof window === "undefined") return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;

    let frame = 0;
    let nextX = 0;
    let nextY = 0;

    const onMove = (event: PointerEvent) => {
      const rect = node.getBoundingClientRect();
      if (rect.width === 0) return;
      const dx = (event.clientX - (rect.left + rect.width / 2)) / rect.width;
      const dy = (event.clientY - (rect.top + rect.height / 2)) / rect.height;
      nextX = Math.max(-1, Math.min(1, dx)) * 7;
      nextY = Math.max(-1, Math.min(1, dy)) * 5;
      if (frame) return;
      frame = window.requestAnimationFrame(() => {
        frame = 0;
        node.style.setProperty("--df-look-x", `${nextX.toFixed(1)}px`);
        node.style.setProperty("--df-look-y", `${nextY.toFixed(1)}px`);
      });
    };

    window.addEventListener("pointermove", onMove, { passive: true });
    return () => {
      window.removeEventListener("pointermove", onMove);
      if (frame) window.cancelAnimationFrame(frame);
    };
  }, []);

  const accent = ACCENT_BY_MOOD[active];
  const decorative = alt === "";

  const style = {
    width: size,
    "--df-level": level.toFixed(3),
    "--df-blink-delay": `${blinkDelay.toFixed(2)}s`,
  } as CSSProperties;

  return (
    <svg
      ref={ref}
      viewBox="0 0 512 420"
      className={`drako-face ${className}`.trim()}
      data-mood={active}
      data-blink={BLINKS[active] ? "true" : "false"}
      data-talking={talking ? "true" : "false"}
      data-listening={listening ? "true" : "false"}
      data-reaction={reaction}
      style={style}
      role={decorative ? undefined : "img"}
      aria-hidden={decorative ? true : undefined}
      aria-label={decorative ? undefined : (alt ?? `Drako, expresión ${MOOD_LABEL[active]}`)}
      focusable="false"
    >
      <g className="df-head">
        {renderGroup(SILHOUETTE, "df-silhouette")}
        <g className="df-gaze">
          {renderGroup(EYES_BY_MOOD[active], "df-eyes")}
        </g>
        {accent ? renderGroup(accent, "df-accent") : null}
        {talking ? renderGroup(MOUTH, "df-mouth") : null}
      </g>
    </svg>
  );
}
