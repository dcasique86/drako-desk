import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Icon } from "@/components/Icon";
import { useToast } from "@/components/Overlays";
import { Button, IconButton, PageSpinner, TextInput } from "@/components/ui";
import { AppError, focusApi } from "@/lib/bridge";
import { formatClock, formatDuration, formatTime, relativeTime, todayKey } from "@/lib/time";
import type { FocusSession, FocusStats } from "@/lib/types";

type TimerStatus = "idle" | "running" | "paused";

interface StoredTimer {
  status: TimerStatus;
  durationSec: number;
  remainingSec: number;
  endAt: number | null;
  startedAt: string | null;
  label: string;
}

const STORAGE_KEY = "drako.focus.timer.v1";
const PRESETS = [25, 50, 90];

function readStored(): StoredTimer | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as StoredTimer;
    if (typeof parsed.durationSec !== "number") return null;
    return parsed;
  } catch {
    return null;
  }
}

export function FocusView() {
  const stored = useRef<StoredTimer | null>(readStored());
  const [durationSec, setDurationSec] = useState(stored.current?.durationSec ?? 25 * 60);
  const [remainingSec, setRemainingSec] = useState(stored.current?.remainingSec ?? 25 * 60);
  const [status, setStatus] = useState<TimerStatus>(stored.current?.status ?? "idle");
  const [label, setLabel] = useState(stored.current?.label ?? "");
  const [sessions, setSessions] = useState<FocusSession[]>([]);
  const [stats, setStats] = useState<FocusStats | null>(null);
  const [loading, setLoading] = useState(true);
  const [customOpen, setCustomOpen] = useState(false);
  const [customMinutes, setCustomMinutes] = useState("40");

  const endAtRef = useRef<number | null>(stored.current?.endAt ?? null);
  const startedAtRef = useRef<string | null>(stored.current?.startedAt ?? null);
  const toast = useToast();
  const completing = useRef(false);

  const loadData = useCallback(async () => {
    const [list, summary] = await Promise.all([focusApi.list(12), focusApi.stats()]);
    setSessions(list);
    setStats(summary);
  }, []);

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        await loadData();
      } catch (err) {
        toast.push(err instanceof AppError ? err.message : "No se pudo cargar el historial", "danger");
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const persist = useCallback(
    (next: Partial<StoredTimer>) => {
      const payload: StoredTimer = {
        status,
        durationSec,
        remainingSec,
        endAt: endAtRef.current,
        startedAt: startedAtRef.current,
        label,
        ...next,
      };
      localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
    },
    [status, durationSec, remainingSec, label],
  );

  const saveSession = useCallback(
    async (completed: boolean, elapsedSeconds: number) => {
      if (!startedAtRef.current || elapsedSeconds < 30) return;
      try {
        await focusApi.save({
          label: label.trim() || "Sesión de enfoque",
          durationSeconds: Math.round(elapsedSeconds),
          completed,
          startedAt: startedAtRef.current,
          endedAt: new Date().toISOString(),
        });
        await loadData();
      } catch {
        toast.push("No se pudo guardar la sesión de enfoque", "danger");
      }
    },
    [label, loadData, toast],
  );

  const finish = useCallback(
    async (elapsedOverride?: number) => {
      if (completing.current) return;
      completing.current = true;
      const elapsed = elapsedOverride ?? durationSec;
      setStatus("idle");
      setRemainingSec(durationSec);
      endAtRef.current = null;
      await saveSession(true, elapsed);
      startedAtRef.current = null;
      persist({ status: "idle", remainingSec: durationSec, endAt: null, startedAt: null });
      completing.current = false;
      toast.push("Bloque completado. Buen trabajo.", "success");
    },
    [durationSec, persist, saveSession, toast],
  );

  /* Restaura una sesión que seguía en marcha al cerrar o cambiar de vista. */
  useEffect(() => {
    const state = readStored();
    if (!state) return;
    if (state.status === "running" && state.endAt) {
      const left = Math.round((state.endAt - Date.now()) / 1000);
      if (left <= 0) {
        startedAtRef.current = state.startedAt;
        void finish(state.durationSec);
      } else {
        setRemainingSec(left);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (status !== "running") return;
    const tick = () => {
      if (!endAtRef.current) return;
      const left = Math.max(0, Math.round((endAtRef.current - Date.now()) / 1000));
      setRemainingSec(left);
      if (left === 0) void finish(durationSec);
    };
    tick();
    const id = window.setInterval(tick, 500);
    return () => window.clearInterval(id);
  }, [status, durationSec, finish]);

  const start = () => {
    const seconds = remainingSec > 0 ? remainingSec : durationSec;
    endAtRef.current = Date.now() + seconds * 1000;
    if (!startedAtRef.current) startedAtRef.current = new Date().toISOString();
    setRemainingSec(seconds);
    setStatus("running");
    persist({ status: "running", remainingSec: seconds, endAt: endAtRef.current });
  };

  const pause = () => {
    if (!endAtRef.current) return;
    const left = Math.max(0, Math.round((endAtRef.current - Date.now()) / 1000));
    setRemainingSec(left);
    setStatus("paused");
    endAtRef.current = null;
    persist({ status: "paused", remainingSec: left, endAt: null });
  };

  const reset = async () => {
    const state = readStored();
    const elapsed = state?.startedAt
      ? Math.round((Date.now() - new Date(state.startedAt).getTime()) / 1000)
      : 0;
    setStatus("idle");
    setRemainingSec(durationSec);
    endAtRef.current = null;
    const hadSession = startedAtRef.current !== null;
    startedAtRef.current = null;
    if (hadSession && elapsed >= 30) {
      await saveSession(false, Math.min(elapsed, durationSec));
      toast.push(`Sesión parcial guardada (${formatDuration(Math.min(elapsed, durationSec))})`, "neutral");
    }
    persist({ status: "idle", remainingSec: durationSec, endAt: null, startedAt: null });
  };

  const choosePreset = (minutes: number) => {
    if (status !== "idle") return;
    const seconds = minutes * 60;
    setDurationSec(seconds);
    setRemainingSec(seconds);
    setCustomOpen(false);
    persist({ durationSec: seconds, remainingSec: seconds });
  };

  const applyCustom = () => {
    const minutes = Number.parseInt(customMinutes, 10);
    if (Number.isNaN(minutes) || minutes < 1 || minutes > 180) {
      toast.push("Introduce entre 1 y 180 minutos", "danger");
      return;
    }
    choosePreset(minutes);
  };

  const progress = useMemo(() => {
    if (durationSec === 0) return 0;
    return Math.min(1, Math.max(0, 1 - remainingSec / durationSec));
  }, [durationSec, remainingSec]);

  const radius = 118;
  const circumference = 2 * Math.PI * radius;
  const isActivePreset = PRESETS.includes(durationSec / 60);

  const todayKeyValue = todayKey();
  const todaySessions = sessions.filter((session) => session.startedAt.slice(0, 10) === todayKeyValue);

  return (
    <div className="view">
      <header className="view-header">
        <div className="view-header-main">
          <span className="view-eyebrow">Concentración</span>
          <h1 className="view-title">Enfoque</h1>
          <p className="view-subtitle">
            {status === "running"
              ? "En marcha. El resto puede esperar."
              : status === "paused"
                ? "En pausa. Retoma cuando estés listo."
                : "Un bloque de tiempo, sin interrupciones."}
          </p>
        </div>
        <div className="view-actions">
          <Button
            variant="ghost"
            icon="reset"
            size="sm"
            onClick={() => void reset()}
            disabled={status === "idle" && remainingSec === durationSec}
          >
            Reiniciar
          </Button>
        </div>
      </header>

      <div className="view-body">
        <div className="view-inner focus-layout">
          <div className="focus-main">
            <div className="focus-timer-card">
              <div className="focus-presets">
                {PRESETS.map((minutes) => (
                  <button
                    key={minutes}
                    type="button"
                    className="focus-preset"
                    data-active={durationSec === minutes * 60}
                    disabled={status !== "idle"}
                    onClick={() => choosePreset(minutes)}
                  >
                    {minutes} min
                  </button>
                ))}
                <button
                  type="button"
                  className="focus-preset"
                  data-active={!isActivePreset}
                  disabled={status !== "idle"}
                  onClick={() => setCustomOpen((open) => !open)}
                >
                  <Icon name="clock" size={13} /> Personalizado
                </button>
              </div>

              {customOpen && status === "idle" ? (
                <div className="custom-duration animate-in">
                  <TextInput
                    type="number"
                    min={1}
                    max={180}
                    value={customMinutes}
                    onChange={(event) => setCustomMinutes(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") applyCustom();
                    }}
                    aria-label="Minutos personalizados"
                    className="custom-duration-input"
                  />
                  <span className="dim">minutos</span>
                  <Button variant="secondary" size="sm" onClick={applyCustom}>
                    Aplicar
                  </Button>
                </div>
              ) : null}

              <div className="focus-ring-wrap" data-status={status}>
                <svg className="focus-ring" viewBox="0 0 260 260" aria-hidden="true">
                  <circle className="focus-ring-track" cx="130" cy="130" r={radius} />
                  <circle
                    className="focus-ring-progress"
                    cx="130"
                    cy="130"
                    r={radius}
                    strokeDasharray={circumference}
                    strokeDashoffset={circumference * (1 - progress)}
                  />
                </svg>
                <div className="focus-ring-content">
                  <span className="focus-clock">{formatClock(remainingSec)}</span>
                  <span className="focus-clock-label">
                    {status === "running" ? "en curso" : status === "paused" ? "pausado" : `${Math.round(durationSec / 60)} minutos`}
                  </span>
                </div>
              </div>

              <div className="focus-label-row">
                <Icon name="sparkles" size={14} className="dim" />
                <TextInput
                  className="focus-label-input"
                  placeholder="¿En qué vas a trabajar?"
                  value={label}
                  maxLength={80}
                  onChange={(event) => {
                    setLabel(event.target.value);
                    persist({ label: event.target.value });
                  }}
                  disabled={status === "running"}
                />
              </div>

              <div className="focus-controls">
                {status === "running" ? (
                  <Button variant="secondary" icon="pause" onClick={pause}>
                    Pausar
                  </Button>
                ) : (
                  <Button variant="primary" icon="play" onClick={start}>
                    {status === "paused" ? "Reanudar" : "Empezar"}
                  </Button>
                )}
                <IconButton icon="reset" label="Reiniciar" variant="solid" onClick={() => void reset()} />
              </div>
            </div>

            <p className="section-note">
              El temporizador sigue contando si cambias de sección: el tiempo se calcula sobre una
              marca real, no sobre ticks del navegador.
            </p>
          </div>

          <aside className="focus-side">
            <div className="stat-grid">
              <div className="stat-card">
                <span className="stat-label">Hoy</span>
                <span className="stat-value">{formatDuration(stats?.todaySeconds ?? 0)}</span>
                <span className="stat-foot">{todaySessions.length} sesión(es)</span>
              </div>
              <div className="stat-card">
                <span className="stat-label">Esta semana</span>
                <span className="stat-value">{formatDuration(stats?.weekSeconds ?? 0)}</span>
                <span className="stat-foot">{stats?.completedSessions ?? 0} completadas</span>
              </div>
            </div>

            <div className="card">
              <header className="card-header">
                <div className="card-heading">
                  <h2 className="card-title">Sesiones recientes</h2>
                  <p className="card-description">Guardadas en tu equipo.</p>
                </div>
              </header>
              <div className="card-body no-padding">
                {loading ? (
                  <PageSpinner label="Cargando" />
                ) : sessions.length === 0 ? (
                  <p className="empty-inline">Todavía no hay sesiones registradas.</p>
                ) : (
                  <ul className="session-list">
                    {sessions.map((session) => (
                      <li key={session.id} className="session-item">
                        <span className="session-mark" data-completed={session.completed}>
                          <Icon name={session.completed ? "check" : "clock"} size={11} />
                        </span>
                        <div className="grow">
                          <div className="session-label truncate">{session.label}</div>
                          <div className="session-meta">
                            {relativeTime(session.startedAt)} · {formatTime(session.startedAt)}
                          </div>
                        </div>
                        <span className="session-duration">{formatDuration(session.durationSeconds)}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          </aside>
        </div>
      </div>
    </div>
  );
}
