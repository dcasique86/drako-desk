import { useEffect, useMemo, useState } from "react";
import { Icon } from "@/components/Icon";
import { Modal, useConfirm, useToast } from "@/components/Overlays";
import { Button, EmptyState, Field, IconButton, PageSpinner, TextInput } from "@/components/ui";
import { AppError, habitsApi } from "@/lib/bridge";
import {
  WEEKDAY_SHORT,
  formatDayLabel,
  parseDayKey,
  todayKey,
  weekDays,
} from "@/lib/time";
import type { HabitWithLogs } from "@/lib/types";

const COLORS = ["#ff7a45", "#f4c04f", "#52d99a", "#77aaff", "#c79bff", "#ff8fab"];

export function HabitsView() {
  const [habits, setHabits] = useState<HabitWithLogs[]>([]);
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const [color, setColor] = useState(COLORS[0]!);
  const [target, setTarget] = useState(7);
  const [saving, setSaving] = useState(false);

  const confirm = useConfirm();
  const toast = useToast();

  const days = useMemo(() => weekDays(), []);
  const today = todayKey();

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const list = await habitsApi.list();
        if (alive) setHabits(list);
      } catch (err) {
        toast.push(err instanceof AppError ? err.message : "No se pudieron cargar los hábitos", "danger");
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const weekTotal = habits.reduce(
    (acc, habit) => acc + habit.logs.filter((day) => days.includes(day)).length,
    0,
  );

  const create = async () => {
    const value = name.trim();
    if (!value || saving) return;
    setSaving(true);
    try {
      const habit = await habitsApi.create(value, color, target);
      setHabits((current) => [...current, { ...habit, logs: [], streak: 0 }]);
      setName("");
      setTarget(7);
      setCreating(false);
      toast.push("Hábito creado", "success");
    } catch (err) {
      toast.push(err instanceof AppError ? err.message : "No se pudo crear el hábito", "danger");
    } finally {
      setSaving(false);
    }
  };

  const toggleDay = async (habit: HabitWithLogs, day: string) => {
    if (parseDayKey(day) > new Date()) return;
    const has = habit.logs.includes(day);
    setHabits((current) =>
      current.map((item) =>
        item.id === habit.id
          ? {
              ...item,
              logs: has ? item.logs.filter((value) => value !== day) : [...item.logs, day],
              streak: item.streak,
            }
          : item,
      ),
    );
    try {
      await habitsApi.toggleDay(habit.id, day);
      const refreshed = await habitsApi.list();
      setHabits(refreshed);
    } catch {
      toast.push("No se pudo actualizar el hábito", "danger");
      setHabits(await habitsApi.list());
    }
  };

  const remove = async (habit: HabitWithLogs) => {
    const ok = await confirm({
      title: "Eliminar hábito",
      description: `"${habit.name}" y todo su historial de marcas se borrarán permanentemente.`,
      confirmLabel: "Eliminar",
      tone: "danger",
    });
    if (!ok) return;
    await habitsApi.remove(habit.id);
    setHabits((current) => current.filter((item) => item.id !== habit.id));
    toast.push("Hábito eliminado", "success");
  };

  const weekProgress = habits.length
    ? Math.round((weekTotal / (habits.length * 7)) * 100)
    : 0;

  return (
    <div className="view">
      <header className="view-header">
        <div className="view-header-main">
          <span className="view-eyebrow">Rutinas</span>
          <h1 className="view-title">Hábitos</h1>
          <p className="view-subtitle">
            {habits.length === 0
              ? "Empieza con uno pequeño. La constancia llega después."
              : `${weekTotal} marca${weekTotal === 1 ? "" : "s"} esta semana · ${weekProgress}% del objetivo`}
          </p>
        </div>
        <div className="view-actions">
          <Button variant="primary" icon="plus" size="sm" onClick={() => setCreating(true)}>
            Nuevo hábito
          </Button>
        </div>
      </header>

      <div className="view-body">
        <div className="view-inner">
          {loading ? (
            <PageSpinner label="Cargando hábitos" />
          ) : habits.length === 0 ? (
            <EmptyState
              icon="habits"
              title="Aún no sigues ningún hábito"
              description="Un hábito es una promesa pequeña que se repite. Crea el primero y marca los días que cumplas."
              action={
                <Button variant="primary" icon="plus" onClick={() => setCreating(true)}>
                  Crear mi primer hábito
                </Button>
              }
            />
          ) : (
            <div className="card habits-card">
              <div className="habits-grid habits-grid-head">
                <div className="habits-name-cell">Hábito</div>
                <div className="habits-days">
                  {days.map((day, index) => (
                    <div key={day} className="habit-day-head" data-today={day === today}>
                      <span className="habit-day-letter">{WEEKDAY_SHORT[index]}</span>
                      <span className="habit-day-number">{parseDayKey(day).getDate()}</span>
                    </div>
                  ))}
                </div>
                <div className="habits-streak-cell" title="Racha actual en días">
                  <Icon name="habits" size={13} />
                </div>
                <div className="habits-actions-cell" />
              </div>

              {habits.map((habit) => {
                const weekCount = habit.logs.filter((day) => days.includes(day)).length;
                const reached = weekCount >= habit.targetPerWeek;
                return (
                  <div key={habit.id} className="habits-grid habits-row">
                    <div className="habits-name-cell">
                      <span className="habit-swatch" style={{ background: habit.color }} />
                      <div className="habit-name-group">
                        <span className="habit-name">{habit.name}</span>
                        <span className="habit-target" data-reached={reached}>
                          {weekCount}/{habit.targetPerWeek} por semana
                        </span>
                      </div>
                    </div>
                    <div className="habits-days">
                      {days.map((day, index) => {
                        const done = habit.logs.includes(day);
                        const future = parseDayKey(day) > new Date();
                        return (
                          <button
                            key={day}
                            type="button"
                            className="habit-cell"
                            data-done={done}
                            data-today={day === today}
                            data-future={future}
                            disabled={future}
                            aria-label={`${habit.name} · ${formatDayLabel(day)}`}
                            aria-pressed={done}
                            onClick={() => void toggleDay(habit, day)}
                          >
                            <span className="habit-cell-letter">{WEEKDAY_SHORT[index]}</span>
                            <Icon name="check" size={12} strokeWidth={2.6} className="habit-cell-check" />
                          </button>
                        );
                      })}
                    </div>
                    <div className="habits-streak-cell">
                      <span className="streak-badge" data-active={habit.streak > 0}>
                        <Icon name="habits" size={12} />
                        {habit.streak}
                      </span>
                    </div>
                    <div className="habits-actions-cell">
                      <IconButton
                        icon="trash"
                        label="Eliminar hábito"
                        size={14}
                        onClick={() => void remove(habit)}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          <p className="section-note">
            Las marcas se guardan por día en la base de datos local. Solo puedes marcar hasta hoy;
            el futuro queda deshabilitado a propósito.
          </p>
        </div>
      </div>

      {creating ? (
        <Modal
          title="Nuevo hábito"
          description="Nombra la rutina y elige cuántos días por semana quieres cumplirla."
          onClose={() => setCreating(false)}
          footer={
            <>
              <Button variant="ghost" onClick={() => setCreating(false)}>
                Cancelar
              </Button>
              <Button variant="primary" onClick={() => void create()} loading={saving} disabled={!name.trim()}>
                Crear hábito
              </Button>
            </>
          }
        >
          <Field label="Nombre" htmlFor="habit-name">
            <TextInput
              id="habit-name"
              autoFocus
              placeholder="Ej. Leer 20 minutos"
              value={name}
              onChange={(event) => setName(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") void create();
              }}
            />
          </Field>

          <Field label="Color">
            <div className="color-picker">
              {COLORS.map((option) => (
                <button
                  key={option}
                  type="button"
                  className="color-option"
                  data-active={color === option}
                  style={{ background: option }}
                  aria-label={`Color ${option}`}
                  onClick={() => setColor(option)}
                />
              ))}
            </div>
          </Field>

          <Field label="Objetivo semanal" hint="Un objetivo realista es más fácil de sostener.">
            <div className="target-picker">
              {[3, 4, 5, 6, 7].map((value) => (
                <button
                  key={value}
                  type="button"
                  className="target-option"
                  data-active={target === value}
                  onClick={() => setTarget(value)}
                >
                  {value} días
                </button>
              ))}
            </div>
          </Field>
        </Modal>
      ) : null}
    </div>
  );
}
