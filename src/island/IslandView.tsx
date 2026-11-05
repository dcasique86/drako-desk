import type { KeyboardEvent, MouseEvent } from "react";
import { DrakoFace, DRAKO_MOODS, type DrakoMood } from "@/components/DrakoFace";
import { islandApi } from "@/lib/bridge";

/**
 * Lee la expresión de `?mood=` (útil para previsualizar las 12 sin tocar
 * código). Cualquier valor desconocido cae en `neutral`.
 */
function readMood(): DrakoMood {
  if (typeof window === "undefined") return "neutral";
  const value = new URLSearchParams(window.location.search).get("mood");
  return DRAKO_MOODS.includes(value as DrakoMood) ? (value as DrakoMood) : "neutral";
}

/**
 * Isla compacta. Muestra la mascota aprobada y demuestra la ventana,
 * la IPC y el ciclo de vida.
 *
 * - Clic: restaura la ventana principal.
 * - Mayús + clic: sale por completo (provisional hasta que la Fase 4
 *   conecte el ajuste de cierre con una opción visible).
 */
export function IslandView() {
  const mood = readMood();

  const activate = (event: MouseEvent<HTMLElement>) => {
    if (event.shiftKey) {
      void islandApi.exit();
      return;
    }
    void islandApi.restoreMain();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      void islandApi.restoreMain();
    }
  };

  return (
    <main
      className="island"
      data-state="compact"
      role="button"
      tabIndex={0}
      aria-label="Drako Island. Abrir Drako Desk."
      title="Abrir Drako Desk · Mayús+clic para salir de Drako"
      onClick={activate}
      onKeyDown={onKeyDown}
    >
      <span className="island-face">
        <DrakoFace mood={mood} size={58} />
      </span>

      <span className="island-copy">
        <span className="island-name">Drako</span>
        <span className="island-status">
          <span className="island-dot" aria-hidden="true" />
          Listo
        </span>
      </span>
    </main>
  );
}
