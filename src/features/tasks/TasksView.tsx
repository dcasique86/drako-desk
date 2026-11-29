import { useEffect, useMemo, useRef, useState } from "react";
import { Icon, type IconName } from "@/components/Icon";
import { drakoMood } from "@/components/DrakoFace";
import { useConfirm, useToast } from "@/components/Overlays";
import {
  Badge,
  Button,
  EmptyState,
  IconButton,
  PageSpinner,
  Segmented,
  TextInput,
} from "@/components/ui";
import { actionsApi, AppError, tasksApi } from "@/lib/bridge";
import { formatFullDate, formatDayLabel, todayKey } from "@/lib/time";
import type { ActionProposal, DeferPreset, Task, TaskDraftInput } from "@/lib/types";

type Filter = "pending" | "today" | "done" | "all";

const PRIORITY_LABEL: Record<number, string> = { 0: "Baja", 1: "Normal", 2: "Alta" };

const DEFER_OPTIONS: {
  value: DeferPreset;
  label: string;
  hint: string;
  icon: IconName;
}[] = [
  { value: "hour", label: "En una hora", hint: "", icon: "clock" },
  { value: "tonight", label: "Esta noche", hint: "20:00", icon: "clock" },
  { value: "tomorrow", label: "Mañana", hint: "09:00", icon: "calendar" },
  { value: "weekend", label: "Fin de semana", hint: "10:00", icon: "calendar" },
];

const PROPOSAL_LABEL: Record<string, string> = {
  "task.create": "Nueva tarea",
  "task.update": "Editar tarea",
  "task.complete": "Completar tarea",
};

interface DraftEdit {
  dueDate: string;
  dueTime: string;
  reviewed: boolean;
}

function seedDraft(draft: {
  dueDate: string | null;
  dueTime: string | null;
  requiresDateReview: boolean;
}): DraftEdit {
  return {
    dueDate: draft.dueDate ?? "",
    dueTime: draft.dueTime ?? "",
    reviewed: !draft.requiresDateReview,
  };
}

export function TasksView({ quickTaskNonce = 0 }: { quickTaskNonce?: number }) {
  const [tasks, setTasks] = useState<Task[]>([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<Filter>("pending");
  const [title, setTitle] = useState("");
  const [priority, setPriority] = useState(1);
  const [dueDate, setDueDate] = useState("");
  const [dueTime, setDueTime] = useState("");
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [deferOpen, setDeferOpen] = useState<string | null>(null);

  const [aiText, setAiText] = useState("");
  const [proposing, setProposing] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);
  const [proposals, setProposals] = useState<ActionProposal[]>([]);
  const [edits, setEdits] = useState<Record<string, DraftEdit>>({});
  const [applyingId, setApplyingId] = useState<string | null>(null);

  const inputRef = useRef<HTMLInputElement>(null);
  const aiInputRef = useRef<HTMLInputElement>(null);
  const confirm = useConfirm();
  const toast = useToast();

  const load = async () => {
    setTasks(await tasksApi.list());
  };

  const rememberDrafts = (list: ActionProposal[]) => {
    setEdits((current) => {
      const next = { ...current };
      for (const proposal of list) {
        if (next[proposal.id] || proposal.kind === "task.complete") continue;
        next[proposal.id] = seedDraft(proposal.draft);
      }
      return next;
    });
  };

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const [list, pending] = await Promise.all([
          tasksApi.list(),
          actionsApi.list().catch(() => [] as ActionProposal[]),
        ]);
        if (alive) {
          setTasks(list);
          setProposals(pending);
          rememberDrafts(pending);
        }
      } catch (err) {
        toast.push(err instanceof AppError ? err.message : "No se pudieron cargar las tareas", "danger");
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // La isla puede completar o posponer una tarea sin que esta vista se
  // entere: al recuperar el foco se vuelve a leer SQLite.
  useEffect(() => {
    const reload = () => {
      if (document.visibilityState === "visible") void load().catch(() => undefined);
    };
    window.addEventListener("focus", reload);
    return () => window.removeEventListener("focus", reload);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Ctrl+Shift+Space: la ventana ya está aquí, solo hay que dejar el cursor
  // en el campo de nueva tarea.
  useEffect(() => {
    if (!quickTaskNonce) return;
    setDetailsOpen(false);
    inputRef.current?.focus();
    inputRef.current?.scrollIntoView({ block: "center", behavior: "smooth" });
  }, [quickTaskNonce]);

  // Cerrar el menú de posposición al pulsar fuera o con Escape.
  useEffect(() => {
    if (!deferOpen) return;
    const close = () => setDeferOpen(null);
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setDeferOpen(null);
    };
    window.addEventListener("click", close);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("click", close);
      window.removeEventListener("keydown", onKey);
    };
  }, [deferOpen]);

  const counts = useMemo(() => {
    const today = todayKey();
    return {
      pending: tasks.filter((task) => task.status === "pending").length,
      today: tasks.filter((task) => task.status === "pending" && task.dueDate === today).length,
      done: tasks.filter((task) => task.status === "done").length,
      all: tasks.length,
    };
  }, [tasks]);

  const visible = useMemo(() => {
    const today = todayKey();
    const filtered = tasks.filter((task) => {
      if (filter === "pending") return task.status === "pending";
      if (filter === "done") return task.status === "done";
      if (filter === "today") return task.status === "pending" && task.dueDate !== null && task.dueDate <= today;
      return true;
    });
    const weight = (task: Task) => (task.status === "done" ? 1 : 0);
    return [...filtered].sort((a, b) => {
      if (weight(a) !== weight(b)) return weight(a) - weight(b);
      if (b.priority !== a.priority) return b.priority - a.priority;
      if (a.dueDate && b.dueDate && a.dueDate !== b.dueDate) return a.dueDate < b.dueDate ? -1 : 1;
      if (a.dueDate && !b.dueDate) return -1;
      if (!a.dueDate && b.dueDate) return 1;
      return a.createdAt < b.createdAt ? 1 : -1;
    });
  }, [tasks, filter]);

  const createTask = async () => {
    const value = title.trim();
    if (!value || busy) return;
    setBusy(true);
    try {
      const created = await tasksApi.create({
        title: value,
        priority,
        dueDate: dueDate || null,
        dueTime: dueDate ? dueTime || null : null,
      });
      setTasks((current) => [created, ...current]);
      setTitle("");
      setDueDate("");
      setDueTime("");
      setPriority(1);
      setDetailsOpen(false);
      inputRef.current?.focus();
    } catch (err) {
      toast.push(err instanceof AppError ? err.message : "No se pudo crear la tarea", "danger");
    } finally {
      setBusy(false);
    }
  };

  const propose = async () => {
    const value = aiText.trim();
    if (!value || proposing) return;
    setProposing(true);
    setAiError(null);
    try {
      const list = await actionsApi.propose(value);
      if (list.length === 0) {
        setAiError(
          "No encontré una acción de tareas en tu petición. Prueba con algo como «añade llamar al dentista mañana a las 9».",
        );
        return;
      }
      setProposals((current) => [
        ...list,
        ...current.filter((item) => !list.some((next) => next.id === item.id)),
      ]);
      rememberDrafts(list);
      setAiText("");
      aiInputRef.current?.focus();
    } catch (err) {
      setAiError(
        err instanceof AppError ? err.message : "No se pudo interpretar la petición.",
      );
    } finally {
      setProposing(false);
    }
  };

  const updateEdit = (id: string, patch: Partial<DraftEdit>) => {
    setEdits((current) => ({
      ...current,
      [id]: { ...current[id]!, ...patch },
    }));
  };

  const dismissProposal = async (proposal: ActionProposal) => {
    setProposals((current) => current.filter((item) => item.id !== proposal.id));
    setEdits((current) => {
      const next = { ...current };
      delete next[proposal.id];
      return next;
    });
    try {
      await actionsApi.dismiss(proposal.id);
    } catch {
      /* La propuesta puede haber caducado: quitarla de la vista basta. */
    }
  };

  const applyProposal = async (proposal: ActionProposal) => {
    if (applyingId) return;
    setApplyingId(proposal.id);

    const edit = edits[proposal.id];
    let input: TaskDraftInput | null = null;
    if (proposal.kind !== "task.complete") {
      const base = edit ?? seedDraft(proposal.draft);
      if (base.dueTime && !base.dueDate) {
        toast.push("Indica el día si quieres fijar una hora.", "danger");
        setApplyingId(null);
        return;
      }
      input = {
        title: proposal.draft.title,
        notes: proposal.draft.notes,
        priority: proposal.draft.priority,
        dueDate: base.dueDate || null,
        dueTime: base.dueTime || null,
      };
    }

    try {
      const applied = await actionsApi.confirm(proposal.id, input);
      setTasks((current) => {
        const exists = current.some((task) => task.id === applied.task.id);
        return exists
          ? current.map((task) => (task.id === applied.task.id ? applied.task : task))
          : [applied.task, ...current];
      });
      setProposals((current) => current.filter((item) => item.id !== proposal.id));
      setEdits((current) => {
        const next = { ...current };
        delete next[proposal.id];
        return next;
      });
      toast.push(
        proposal.kind === "task.complete"
          ? "Tarea completada"
          : proposal.kind === "task.update"
            ? "Tarea actualizada"
            : "Tarea creada",
        "success",
      );
    } catch (err) {
      const message =
        err instanceof AppError ? err.message : "No se pudo aplicar la propuesta.";
      toast.push(message, "danger");
      if (
        err instanceof AppError &&
        (err.code === "PROPOSAL_EXPIRED" || err.code === "PROPOSAL_NOT_FOUND")
      ) {
        setProposals((current) => current.filter((item) => item.id !== proposal.id));
      }
    } finally {
      setApplyingId(null);
    }
  };

  const toggle = async (task: Task) => {
    const completing = task.status !== "done";
    setTasks((current) =>
      current.map((item) =>
        item.id === task.id
          ? { ...item, status: item.status === "done" ? "pending" : "done" }
          : item,
      ),
    );
    // Completar una tarea se celebra; desmarcarla no.
    if (completing) drakoMood.react("celebrating", 2200);
    try {
      const updated = await tasksApi.toggle(task.id);
      setTasks((current) => current.map((item) => (item.id === updated.id ? updated : item)));
    } catch (err) {
      toast.push(err instanceof AppError ? err.message : "No se pudo actualizar la tarea", "danger");
      await load();
    }
  };

  const remove = async (task: Task) => {
    const ok = await confirm({
      title: "Eliminar tarea",
      description: `"${task.title}" se borrará. Tendrás unos segundos para deshacerlo desde el aviso.`,
      confirmLabel: "Eliminar",
      tone: "danger",
    });
    if (!ok) return;
    setTasks((current) => current.filter((item) => item.id !== task.id));
    try {
      const removed = await tasksApi.remove(task.id);
      toast.push(`«${removed.title}» eliminada`, "neutral", {
        label: "Deshacer",
        onClick: () => void undoRemove(removed),
      });
    } catch {
      toast.push("No se pudo eliminar la tarea", "danger");
      await load();
    }
  };

  const undoRemove = async (task: Task) => {
    try {
      const restored = await tasksApi.restore(task);
      setTasks((current) =>
        current.some((item) => item.id === restored.id)
          ? current.map((item) => (item.id === restored.id ? restored : item))
          : [restored, ...current],
      );
      toast.push("Tarea restaurada", "success");
    } catch (err) {
      toast.push(
        err instanceof AppError ? err.message : "No se pudo restaurar la tarea",
        "danger",
      );
      await load();
    }
  };

  const deferTask = async (task: Task, preset: DeferPreset) => {
    setDeferOpen(null);
    try {
      const updated = await tasksApi.defer(task.id, preset);
      setTasks((current) =>
        current.map((item) => (item.id === updated.id ? updated : item)),
      );
      const when = updated.dueDate
        ? `${formatDayLabel(updated.dueDate)}${updated.dueTime ? ` · ${updated.dueTime}` : ""}`
        : "";
      toast.push(when ? `Pospuesta a ${when}` : "Tarea pospuesta", "success");
    } catch (err) {
      toast.push(
        err instanceof AppError ? err.message : "No se pudo posponer la tarea",
        "danger",
      );
    }
  };

  const clearCompleted = async () => {
    if (counts.done === 0) return;
    const ok = await confirm({
      title: "Vaciar completadas",
      description: `Se eliminarán ${counts.done} tarea(s) completada(s).`,
      confirmLabel: "Vaciar",
      tone: "danger",
    });
    if (!ok) return;
    const removed = await tasksApi.clearCompleted();
    await load();
    toast.push(`${removed} tarea(s) eliminada(s)`, "success");
  };

  const overdue = counts.today > 0;

  return (
    <div className="view">
      <header className="view-header">
        <div className="view-header-main">
          <span className="view-eyebrow">Pendientes</span>
          <h1 className="view-title">Tareas</h1>
          <p className="view-subtitle">
            {counts.pending === 0
              ? "Nada pendiente. Buen momento para respirar."
              : `${counts.pending} pendiente${counts.pending === 1 ? "" : "s"}${overdue ? ` · ${counts.today} para hoy` : ""}`}
          </p>
        </div>
        <div className="view-actions">
          <Button
            variant="ghost"
            icon="trash"
            size="sm"
            onClick={() => void clearCompleted()}
            disabled={counts.done === 0}
          >
            Vaciar completadas
          </Button>
        </div>
      </header>

      <div className="view-body">
        <div className="view-inner">
          <div className="quick-add">
            <div className="quick-add-main">
              <Icon name="plus" size={17} className="quick-add-icon" />
              <TextInput
                ref={inputRef}
                placeholder="¿Qué necesitas hacer?"
                value={title}
                onChange={(event) => setTitle(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") void createTask();
                  if (event.key === "Escape") setDetailsOpen(false);
                }}
                aria-label="Nueva tarea"
              />
              <Button variant="primary" size="sm" onClick={() => void createTask()} loading={busy}>
                Añadir
              </Button>
            </div>
            <div className="quick-add-meta">
              <button
                type="button"
                className="quick-add-toggle"
                onClick={() => setDetailsOpen((open) => !open)}
                aria-expanded={detailsOpen}
              >
                <Icon name="chevronDown" size={13} className={detailsOpen ? "is-rotated" : ""} />
                Detalles
              </button>
              {detailsOpen ? (
                <>
                  <div className="quick-add-details animate-in">
                    <div className="field-inline">
                      <span className="field-inline-label">Prioridad</span>
                      <div className="priority-picker">
                        {[0, 1, 2].map((level) => (
                          <button
                            key={level}
                            type="button"
                            className="priority-option"
                            data-active={priority === level}
                            data-level={level}
                            onClick={() => setPriority(level)}
                          >
                            <span className="priority-dot" />
                            {PRIORITY_LABEL[level]}
                          </button>
                        ))}
                      </div>
                    </div>
                    <div className="field-inline">
                      <span className="field-inline-label">Fecha</span>
                      <input
                        type="date"
                        className="input input-date"
                        value={dueDate}
                        onChange={(event) => {
                          setDueDate(event.target.value);
                          if (!event.target.value) setDueTime("");
                        }}
                        aria-label="Fecha límite"
                      />
                      <input
                        type="time"
                        className="input input-date"
                        value={dueTime}
                        onChange={(event) => setDueTime(event.target.value)}
                        disabled={!dueDate}
                        aria-label="Hora límite"
                      />
                      {dueDate ? (
                        <IconButton
                          icon="x"
                          label="Quitar fecha"
                          size={14}
                          onClick={() => {
                            setDueDate("");
                            setDueTime("");
                          }}
                        />
                      ) : null}
                    </div>
                  </div>
                  {dueTime ? (
                    <p className="quick-add-reminder">
                      <Icon name="clock" size={11} />
                      Drako te avisará a las {dueTime}.
                    </p>
                  ) : null}
                </>
              ) : null}
            </div>
          </div>

          <section className="task-ai">
            <div className="task-ai-head">
              <span className="task-ai-badge">
                <Icon name="sparkles" size={15} />
              </span>
              <div className="task-ai-copy">
                <h2 className="task-ai-title">Pídeselo a Drako</h2>
                <p className="task-ai-text">
                  Escribe en tus palabras qué quieres crear, cambiar o completar. Drako solo
                  propone: nada se guarda hasta que confirmes.
                </p>
              </div>
            </div>

            <div className="task-ai-form">
              <TextInput
                ref={aiInputRef}
                value={aiText}
                placeholder="Ej. añade llamar al dentista mañana a las 9 y completar la de la compra"
                onChange={(event) => setAiText(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") void propose();
                }}
                aria-label="Pedir una tarea a Drako"
              />
              <Button
                variant="secondary"
                icon="sparkles"
                onClick={() => void propose()}
                loading={proposing}
                disabled={!aiText.trim()}
              >
                Proponer
              </Button>
            </div>

            {aiError ? (
              <div className="inline-alert task-ai-error">
                <Icon name="alert" size={15} />
                <div className="grow">{aiError}</div>
                <IconButton icon="x" label="Descartar aviso" size={14} onClick={() => setAiError(null)} />
              </div>
            ) : null}

            {proposals.length > 0 ? (
              <ul className="proposal-list">
                {proposals.map((proposal) => {
                  const edit =
                    proposal.kind === "task.complete"
                      ? null
                      : (edits[proposal.id] ?? seedDraft(proposal.draft));
                  const needsReview =
                    proposal.kind !== "task.complete" && proposal.draft.requiresDateReview;
                  const blocked =
                    needsReview && (!edit?.reviewed || Boolean(edit?.dueTime && !edit?.dueDate));

                  return (
                    <li key={proposal.id} className="proposal" data-kind={proposal.kind}>
                      <div className="proposal-head">
                        <Badge
                          tone={
                            proposal.kind === "task.complete"
                              ? "success"
                              : proposal.kind === "task.update"
                                ? "info"
                                : "accent"
                          }
                          icon={proposal.kind === "task.complete" ? "check" : "sparkles"}
                        >
                          {PROPOSAL_LABEL[proposal.kind] ?? proposal.kind}
                        </Badge>
                        <span className="proposal-confidence">
                          {Math.round(proposal.confidence * 100)}% de confianza
                        </span>
                        <IconButton
                          icon="x"
                          label="Descartar propuesta"
                          size={13}
                          onClick={() => void dismissProposal(proposal)}
                        />
                      </div>

                      {proposal.kind === "task.complete" ? (
                        <div className="proposal-body">
                          <p className="proposal-title">{proposal.task.title}</p>
                          <p className="proposal-note">
                            Se marcará como completada. El resto de la tarea no cambia.
                          </p>
                        </div>
                      ) : (
                        <div className="proposal-body">
                          <p className="proposal-title">{proposal.draft.title}</p>
                          {proposal.kind === "task.update" ? (
                            <p className="proposal-note">
                              Antes: «{proposal.task.title}»
                            </p>
                          ) : null}
                          <div className="proposal-meta">
                            <span className="task-chip">
                              <span className={`priority-dot priority-${proposal.draft.priority}`} />
                              {PRIORITY_LABEL[proposal.draft.priority] ?? "Normal"}
                            </span>
                            {edit?.dueDate ? (
                              <span className="task-chip">
                                <Icon name="calendar" size={11} />
                                {formatFullDate(edit.dueDate, edit.dueTime || null)}
                              </span>
                            ) : (
                              <span className="task-chip">Sin fecha</span>
                            )}
                          </div>

                          {needsReview ? (
                            <div className="proposal-review">
                              <div className="proposal-review-head">
                                <Icon name="alert" size={13} />
                                <span>
                                  La fecha es ambigua. Revísala o corrígela antes de confirmar.
                                </span>
                              </div>
                              <div className="proposal-review-fields">
                                <input
                                  type="date"
                                  className="input input-date"
                                  value={edit?.dueDate ?? ""}
                                  onChange={(event) =>
                                    updateEdit(proposal.id, {
                                      dueDate: event.target.value,
                                      dueTime: event.target.value ? edit?.dueTime ?? "" : "",
                                      reviewed: true,
                                    })
                                  }
                                  aria-label="Fecha revisada"
                                />
                                <input
                                  type="time"
                                  className="input input-date"
                                  value={edit?.dueTime ?? ""}
                                  onChange={(event) =>
                                    updateEdit(proposal.id, {
                                      dueTime: event.target.value,
                                      reviewed: true,
                                    })
                                  }
                                  disabled={!edit?.dueDate}
                                  aria-label="Hora revisada"
                                />
                              </div>
                              <label className="proposal-check">
                                <input
                                  type="checkbox"
                                  checked={Boolean(edit?.reviewed)}
                                  onChange={(event) =>
                                    updateEdit(proposal.id, { reviewed: event.target.checked })
                                  }
                                />
                                <span>He revisado la fecha</span>
                              </label>
                            </div>
                          ) : null}
                        </div>
                      )}

                      <div className="proposal-actions">
                        <Button
                          variant="primary"
                          size="sm"
                          icon="check"
                          onClick={() => void applyProposal(proposal)}
                          loading={applyingId === proposal.id}
                          disabled={blocked || (applyingId !== null && applyingId !== proposal.id)}
                        >
                          Confirmar
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => void dismissProposal(proposal)}
                          disabled={applyingId === proposal.id}
                        >
                          Descartar
                        </Button>
                      </div>
                    </li>
                  );
                })}
              </ul>
            ) : null}
          </section>

          <div className="toolbar">
            <Segmented<Filter>
              value={filter}
              onChange={setFilter}
              options={[
                { value: "pending", label: "Pendientes", count: counts.pending },
                { value: "today", label: "Hoy", count: counts.today },
                { value: "done", label: "Completadas", count: counts.done },
                { value: "all", label: "Todas", count: counts.all },
              ]}
            />
          </div>

          {loading ? (
            <PageSpinner label="Cargando tareas" />
          ) : visible.length === 0 ? (
            <EmptyState
              icon={filter === "done" ? "check" : "tasks"}
              title={
                filter === "done"
                  ? "Aún no hay tareas completadas"
                  : filter === "today"
                    ? "Nada para hoy"
                    : "Tu lista está limpia"
              }
              description={
                filter === "done"
                  ? "Cuando termines algo, márcalo y aparecerá aquí como constancia de tu avance."
                  : "Añade la primera tarea arriba. Sin fecha también vale: lo importante es sacarlo de la cabeza."
              }
            />
          ) : (
            <ul className="task-list">
              {visible.map((task) => {
                const isToday = task.dueDate === todayKey();
                const isOverdue =
                  task.status === "pending" && task.dueDate !== null && task.dueDate < todayKey();
                return (
                  <li
                    key={task.id}
                    className={`task-item${deferOpen === task.id ? " is-defer-open" : ""}`}
                    data-done={task.status === "done"}
                  >
                    <button
                      type="button"
                      className="task-check"
                      onClick={() => void toggle(task)}
                      aria-label={task.status === "done" ? "Marcar como pendiente" : "Marcar como completada"}
                      aria-pressed={task.status === "done"}
                    >
                      <Icon name="check" size={12} strokeWidth={2.4} />
                    </button>
                    <div className="task-copy">
                      <span className="task-title">{task.title}</span>
                      <div className="task-meta">
                        {task.dueDate ? (
                          <span className={`task-chip ${isOverdue ? "is-overdue" : isToday ? "is-today" : ""}`}>
                            <Icon name="calendar" size={11} />
                            {isOverdue ? "Vencida · " : ""}
                            {formatDayLabel(task.dueDate)}
                            {task.dueTime ? ` · ${task.dueTime}` : ""}
                          </span>
                        ) : null}
                        <span className={`task-chip priority-${task.priority}`}>
                          <span className="priority-dot" />
                          {PRIORITY_LABEL[task.priority]}
                        </span>
                        {task.source === "ai" ? (
                          <span className="task-chip is-ai">
                            <Icon name="sparkles" size={10} />
                            Drako
                          </span>
                        ) : null}
                        {task.notes ? <span className="task-chip">{task.notes}</span> : null}
                        {task.status === "pending" && task.dueTime ? (
                          <span className="task-chip">
                            <Icon name="clock" size={10} />
                            Aviso
                          </span>
                        ) : null}
                      </div>
                    </div>
                    {task.status === "pending" ? (
                      <div
                        className="task-defer"
                        onClick={(event) => event.stopPropagation()}
                      >
                        <IconButton
                          icon="clock"
                          label="Posponer tarea"
                          size={14}
                          className="task-defer-btn"
                          aria-expanded={deferOpen === task.id}
                          onClick={() =>
                            setDeferOpen((current) => (current === task.id ? null : task.id))
                          }
                        />
                        {deferOpen === task.id ? (
                          <div className="defer-menu" role="menu">
                            {DEFER_OPTIONS.map((option) => (
                              <button
                                key={option.value}
                                type="button"
                                role="menuitem"
                                className="defer-option"
                                onClick={() => void deferTask(task, option.value)}
                              >
                                <Icon name={option.icon} size={13} />
                                <span className="defer-label">{option.label}</span>
                                {option.hint ? (
                                  <span className="defer-hint">{option.hint}</span>
                                ) : null}
                              </button>
                            ))}
                          </div>
                        ) : null}
                      </div>
                    ) : null}
                    <IconButton
                      icon="trash"
                      label="Eliminar tarea"
                      size={14}
                      className="task-delete"
                      onClick={() => void remove(task)}
                    />
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}
