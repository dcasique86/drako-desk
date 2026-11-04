import { useEffect, useMemo, useRef, useState } from "react";
import { Icon } from "@/components/Icon";
import { useConfirm, useToast } from "@/components/Overlays";
import {
  Button,
  EmptyState,
  IconButton,
  PageSpinner,
  Segmented,
  TextInput,
} from "@/components/ui";
import { AppError, tasksApi } from "@/lib/bridge";
import { formatDayLabel, todayKey } from "@/lib/time";
import type { Task } from "@/lib/types";

type Filter = "pending" | "today" | "done" | "all";

const PRIORITY_LABEL: Record<number, string> = { 0: "Baja", 1: "Normal", 2: "Alta" };

export function TasksView() {
  const [tasks, setTasks] = useState<Task[]>([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<Filter>("pending");
  const [title, setTitle] = useState("");
  const [priority, setPriority] = useState(1);
  const [dueDate, setDueDate] = useState("");
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  const inputRef = useRef<HTMLInputElement>(null);
  const confirm = useConfirm();
  const toast = useToast();

  const load = async () => {
    setTasks(await tasksApi.list());
  };

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const list = await tasksApi.list();
        if (alive) setTasks(list);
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
      });
      setTasks((current) => [created, ...current]);
      setTitle("");
      setDueDate("");
      setPriority(1);
      setDetailsOpen(false);
      inputRef.current?.focus();
    } catch (err) {
      toast.push(err instanceof AppError ? err.message : "No se pudo crear la tarea", "danger");
    } finally {
      setBusy(false);
    }
  };

  const toggle = async (task: Task) => {
    setTasks((current) =>
      current.map((item) =>
        item.id === task.id
          ? { ...item, status: item.status === "done" ? "pending" : "done" }
          : item,
      ),
    );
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
      description: `"${task.title}" se borrará de forma permanente.`,
      confirmLabel: "Eliminar",
      tone: "danger",
    });
    if (!ok) return;
    setTasks((current) => current.filter((item) => item.id !== task.id));
    try {
      await tasksApi.remove(task.id);
    } catch {
      toast.push("No se pudo eliminar la tarea", "danger");
      await load();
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
                      onChange={(event) => setDueDate(event.target.value)}
                      aria-label="Fecha límite"
                    />
                    {dueDate ? (
                      <IconButton icon="x" label="Quitar fecha" size={14} onClick={() => setDueDate("")} />
                    ) : null}
                  </div>
                </div>
              ) : null}
            </div>
          </div>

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
                  <li key={task.id} className="task-item" data-done={task.status === "done"}>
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
                          </span>
                        ) : null}
                        <span className={`task-chip priority-${task.priority}`}>
                          <span className="priority-dot" />
                          {PRIORITY_LABEL[task.priority]}
                        </span>
                        {task.notes ? <span className="task-chip">{task.notes}</span> : null}
                      </div>
                    </div>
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
