import { useCallback, useEffect, useRef, useState } from "react";
import type { KeyboardEvent, MouseEvent, PointerEvent } from "react";
import { DrakoFace, DRAKO_MOODS, drakoMood, type DrakoMood } from "@/components/DrakoFace";
import { Icon } from "@/components/Icon";
import { islandApi, tasksApi } from "@/lib/bridge";
import type { IslandNotice } from "@/lib/types";

/** La bienvenida se va sola; el resto de avisos aguanta un poco más. */
const WELCOME_MS = 8000;
const NOTICE_MS = 10000;
/** Respiro entre un aviso y el siguiente de la cola. */
const CHAIN_DELAY_MS = 1200;
/** Píxeles que hay que mover el puntero para que cuente como arrastre. */
const DRAG_THRESHOLD = 4;

const KICKER: Record<string, string> = {
  welcome: "Bienvenida",
  digest: "Resumen",
  tasks: "Tareas",
  habits: "Hábitos",
  reminder: "Recordatorio",
  snoozed: "Recordatorio",
  ai: "Drako",
};

/**
 * Lee la expresión de `?mood=` (útil para previsualizar las 12 sin tocar
 * código). Cualquier valor desconocido cae en `neutral`.
 */
function readMood(): DrakoMood {
  if (typeof window === "undefined") return "neutral";
  return resolveMood(new URLSearchParams(window.location.search).get("mood") ?? "");
}

function resolveMood(value: string): DrakoMood {
  return DRAKO_MOODS.includes(value as DrakoMood) ? (value as DrakoMood) : "neutral";
}

/**
 * Drako Island.
 *
 * - Compacta: la píldora con la mascota. Clic abre Drako Desk; Mayús+clic
 *   sale por completo (provisional hasta la Fase 4).
 * - Aviso: tarjeta 560×170 con bienvenida, tareas, hábitos o el resultado
 *   de una operación de IA. Se cierra sola o con «Ahora no».
 */
export function IslandView() {
  const [notice, setNotice] = useState<IslandNotice | null>(null);
  const noticeRef = useRef<IslandNotice | null>(null);
  const timerRef = useRef<number | undefined>(undefined);
  const presentRef = useRef<((next: IslandNotice) => void) | null>(null);

  // Arrastre de la burbuja. Los deltas se acumulan y se envían en serie:
  // así dos eventos no compiten por la misma posición de la ventana.
  const dragRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    moved: boolean;
  } | null>(null);
  const dragPending = useRef({ x: 0, y: 0 });
  const dragFrame = useRef<number | undefined>(undefined);
  const dragChain = useRef<Promise<void>>(Promise.resolve());
  const suppressClick = useRef(false);

  const clearTimer = useCallback(() => {
    if (timerRef.current !== undefined) {
      window.clearTimeout(timerRef.current);
      timerRef.current = undefined;
    }
  }, []);

  const closeNotice = useCallback(
    async (chain: boolean) => {
      clearTimer();
      noticeRef.current = null;
      await islandApi.setMode("compact");
      setNotice(null);

      if (!chain) return;

      // Al terminar, la isla pregunta si queda algo más. Así la bienvenida
      // no tapa las tareas pendientes, pero tampoco se atropellan.
      timerRef.current = window.setTimeout(async () => {
        const next = await islandApi.nextNotice();
        if (next && !noticeRef.current) presentRef.current?.(next);
      }, CHAIN_DELAY_MS);
    },
    [clearTimer],
  );

  const present = useCallback(
    (next: IslandNotice) => {
      clearTimer();
      noticeRef.current = next;
      setNotice(next);
      void islandApi.setMode("notice");
      void islandApi.show();
      // Un recordatorio no se va solo: si desaparece a los diez segundos,
      // el usuario puede no haberlo visto y la tarea se queda sin aviso.
      if (next.kind === "reminder") return;
      timerRef.current = window.setTimeout(
        () => {
          void closeNotice(true);
        },
        next.kind === "welcome" ? WELCOME_MS : NOTICE_MS,
      );
    },
    [clearTimer, closeNotice],
  );

  useEffect(() => {
    presentRef.current = present;
  }, [present]);

  const openMain = useCallback(async () => {
    await closeNotice(false);
    await islandApi.restoreMain();
  }, [closeNotice]);

  // Los avisos con acción abren la ventana principal en una vista concreta
  // (por ejemplo, el resumen diario lleva a Actividad).
  const openNoticeAction = useCallback(
    async (current: IslandNotice) => {
      const action = current.action;
      await closeNotice(false);
      if (action?.view) {
        await islandApi.openView(action.view);
      } else {
        await islandApi.restoreMain();
      }
    },
    [closeNotice],
  );

  // Completar desde la isla: la tarea se cierra sin abrir la ventana
  // principal y Drako lo celebra.
  const completeFromNotice = useCallback(
    async (current: IslandNotice) => {
      if (!current.taskId) return;
      try {
        await tasksApi.toggle(current.taskId);
        drakoMood.react("happy", 2200);
      } catch {
        drakoMood.react("alert", 2600);
      }
      await closeNotice(true);
    },
    [closeNotice],
  );

  // Posponer no toca la hora de la tarea: solo mueve el aviso. Se confirma
  // con una tarjeta breve para que no parezca que se perdió.
  const snoozeNotice = useCallback(
    async (current: IslandNotice) => {
      if (!current.taskId) return;
      const minutes = current.snoozeMinutes ?? 10;
      try {
        await tasksApi.snooze(current.taskId, minutes);
        await closeNotice(false);
        present({
          id: `${current.id}-snooze`,
          kind: "snoozed",
          title: "Posponido",
          body: `Te aviso en ${minutes} minutos.`,
          mood: "neutral",
          primaryLabel: "Ver tarea",
          metrics: [],
          action: current.action ?? { label: "Ver tarea", view: "tasks" },
          taskId: null,
          snoozeMinutes: null,
        });
      } catch {
        drakoMood.react("alert", 2600);
        await closeNotice(true);
      }
    },
    [closeNotice, present],
  );

  // Cola de avisos: primero lo que ya estaba pendiente al arrancar y,
  // después, lo que llegue por eventos (por ejemplo, la IA).
  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;

    (async () => {
      const off = await islandApi.onNotice((next) => {
        if (!disposed) present(next);
      });
      if (disposed) {
        off();
        return;
      }
      unlisten = off;

      const first = await islandApi.nextNotice();
      if (!disposed && first) present(first);
    })();

    return () => {
      disposed = true;
      unlisten?.();
      clearTimer();
    };
  }, [present, clearTimer]);

  const activate = (event: MouseEvent<HTMLElement>) => {
    // Tras un arrastre, el clic de soltar no debe abrir la ventana.
    if (suppressClick.current) return;
    if (event.shiftKey) {
      void islandApi.exit();
      return;
    }
    void islandApi.restoreMain();
  };

  const sendDrag = useCallback((dx: number, dy: number) => {
    dragChain.current = dragChain.current.then(async () => {
      try {
        await islandApi.dragBy(dx, dy);
      } catch {
        // Sin ventana nativa no hay nada que mover.
      }
    });
  }, []);

  // Envía como máximo un movimiento por fotograma y conserva la fracción
  // sobrante para que el arrastre no pierda píxeles.
  const flushDrag = useCallback(() => {
    dragFrame.current = undefined;
    const dx = Math.trunc(dragPending.current.x);
    const dy = Math.trunc(dragPending.current.y);
    if (dx === 0 && dy === 0) return;
    dragPending.current.x -= dx;
    dragPending.current.y -= dy;
    sendDrag(dx, dy);
    if (Math.trunc(dragPending.current.x) !== 0 || Math.trunc(dragPending.current.y) !== 0) {
      dragFrame.current = window.requestAnimationFrame(flushDrag);
    }
  }, [sendDrag]);

  const onPointerDown = (event: PointerEvent<HTMLElement>) => {
    if (noticeRef.current || event.button !== 0) return;
    if ((event.target as HTMLElement).closest("button")) return;
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.screenX,
      startY: event.screenY,
      moved: false,
    };
    dragPending.current = { x: 0, y: 0 };
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const onPointerMove = (event: PointerEvent<HTMLElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;

    if (!drag.moved) {
      const dx = event.screenX - drag.startX;
      const dy = event.screenY - drag.startY;
      if (Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
      drag.moved = true;
      suppressClick.current = true;
      // Recupera el tramo recorrido antes de superar el umbral.
      dragPending.current = { x: dx, y: dy };
    } else {
      dragPending.current.x += event.movementX;
      dragPending.current.y += event.movementY;
    }

    if (dragFrame.current === undefined) {
      dragFrame.current = window.requestAnimationFrame(flushDrag);
    }
  };

  const finishDrag = (event: PointerEvent<HTMLElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    dragRef.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    if (!drag.moved) return;

    if (dragFrame.current !== undefined) {
      window.cancelAnimationFrame(dragFrame.current);
      dragFrame.current = undefined;
    }

    // Último tramo pendiente y, después, ajuste a pantalla + guardado.
    const dx = Math.trunc(dragPending.current.x);
    const dy = Math.trunc(dragPending.current.y);
    dragPending.current = { x: 0, y: 0 };
    if (dx !== 0 || dy !== 0) sendDrag(dx, dy);
    dragChain.current = dragChain.current.then(async () => {
      try {
        await islandApi.dragEnd();
      } catch {
        // La posición se volverá a guardar en el próximo arrastre.
      }
    });

    // Si el navegador no emite `click` tras el arrastre, esta marca se
    // limpia igualmente para no bloquear el siguiente clic.
    window.setTimeout(() => {
      suppressClick.current = false;
    }, 0);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    // Enter y Espacio dentro de un botón deben activar ese botón, no abrir
    // la ventana principal desde la raíz.
    const onButton = (event.target as HTMLElement).closest("button") !== null;
    if (noticeRef.current) {
      if (event.key === "Escape") {
        event.preventDefault();
        void closeNotice(true);
      } else if (!onButton && (event.key === "Enter" || event.key === " ")) {
        event.preventDefault();
        void openMain();
      }
      return;
    }
    if (!onButton && (event.key === "Enter" || event.key === " ")) {
      event.preventDefault();
      void islandApi.restoreMain();
    }
  };

  const mood = notice ? resolveMood(notice.mood) : readMood();

  return (
    <main
      className="island"
      data-state={notice ? "notice" : "compact"}
      role={notice ? "dialog" : "button"}
      aria-live={notice ? "polite" : undefined}
      aria-label={
        notice
          ? `${notice.title}. ${notice.body}`
          : "Drako. Abrir Drako Desk. Arrastra para mover."
      }
      tabIndex={0}
      title={
        notice
          ? undefined
          : "Abrir Drako Desk · Arrastra para mover · Mayús+clic para salir"
      }
      onClick={notice ? undefined : activate}
      onKeyDown={onKeyDown}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={finishDrag}
      onPointerCancel={finishDrag}
      onLostPointerCapture={finishDrag}
    >
      {notice ? (
        <>
          <span className="island-face island-face-lg">
            <DrakoFace mood={mood} size={104} />
          </span>

          <div className="island-notice">
            <span className="island-kicker">{KICKER[notice.kind] ?? "Drako"}</span>
            <h1 className="island-title">{notice.title}</h1>
            <p className="island-body">{notice.body}</p>

            {notice.metrics && notice.metrics.length > 0 ? (
              <ul className="island-metrics" aria-label="Métricas de hoy">
                {notice.metrics.map((metric) => (
                  <li key={metric.key} className="island-metric">
                    <span className="island-metric-value">{metric.value}</span>
                    <span className="island-metric-label">{metric.label}</span>
                  </li>
                ))}
              </ul>
            ) : null}

            <div className="island-actions">
              {notice.taskId ? (
                <>
                  <button
                    type="button"
                    className="island-action island-action-primary"
                    onClick={() => void completeFromNotice(notice)}
                  >
                    {notice.primaryLabel}
                  </button>
                  {notice.snoozeMinutes ? (
                    <button
                      type="button"
                      className="island-action"
                      onClick={() => void snoozeNotice(notice)}
                    >
                      Posponer {notice.snoozeMinutes} min
                    </button>
                  ) : null}
                  {notice.action ? (
                    <button
                      type="button"
                      className="island-action"
                      onClick={() => void openNoticeAction(notice)}
                    >
                      {notice.action.label}
                    </button>
                  ) : null}
                </>
              ) : (
                <>
                  <button
                    type="button"
                    className="island-action island-action-primary"
                    onClick={() => void openNoticeAction(notice)}
                  >
                    {notice.primaryLabel}
                  </button>
                  <button
                    type="button"
                    className="island-action"
                    onClick={() => void closeNotice(true)}
                  >
                    Ahora no
                  </button>
                </>
              )}
            </div>
          </div>

          <button
            type="button"
            className="island-close"
            aria-label="Cerrar aviso"
            onClick={() => void closeNotice(true)}
          >
            <Icon name="x" size={13} />
          </button>
        </>
      ) : (
        <span className="island-face">
          <DrakoFace mood={mood} size={62} alt="" />
        </span>
      )}
    </main>
  );
}
