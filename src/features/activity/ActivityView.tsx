import { useEffect, useMemo, useState } from "react";
import { Icon } from "@/components/Icon";
import { useToast } from "@/components/Overlays";
import {
  Badge,
  EmptyState,
  PageSpinner,
  Section,
  Segmented,
} from "@/components/ui";
import { activityApi } from "@/lib/bridge";
import {
  formatDayLabel,
  formatDuration,
  weekdayIndex,
  WEEKDAY_SHORT,
} from "@/lib/time";
import type { ActivityReport } from "@/lib/types";

const RANGES = [
  { value: "7", label: "7 días" },
  { value: "30", label: "30 días" },
  { value: "90", label: "90 días" },
];

export function ActivityView() {
  const [range, setRange] = useState("7");
  const [report, setReport] = useState<ActivityReport | null>(null);
  const [loading, setLoading] = useState(true);
  const toast = useToast();

  useEffect(() => {
    let alive = true;
    setLoading(true);
    (async () => {
      try {
        const data = await activityApi.report(Number(range));
        if (alive) setReport(data);
      } catch {
        if (alive) toast.push("No se pudo cargar la actividad", "danger");
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [range]);

  const maxTasks = useMemo(
    () => Math.max(1, ...(report?.daily.map((day) => day.tasksCompleted) ?? [0])),
    [report],
  );

  const totalHabitMarks = useMemo(
    () => report?.daily.reduce((acc, day) => acc + day.habitsCompleted, 0) ?? 0,
    [report],
  );

  const isEmpty =
    !report ||
    (report.tasks.created === 0 &&
      report.tasks.completed === 0 &&
      report.habits.length === 0 &&
      report.focus.sessions === 0);

  return (
    <div className="view">
      <header className="view-header">
        <div className="view-header-main">
          <span className="view-eyebrow">Progreso</span>
          <h1 className="view-title">Actividad</h1>
          <p className="view-subtitle">
            {report
              ? `${report.tasks.completed} tarea(s) completada(s) · ${formatDuration(report.focus.totalSeconds)} de enfoque`
              : "Lo que has movido de verdad en los últimos días."}
          </p>
        </div>
      </header>

      <div className="view-body">
        <div className="view-inner activity-view">
          <div className="toolbar">
            <Segmented
              value={range}
              onChange={setRange}
              options={RANGES.map((item) => ({
                value: item.value,
                label: item.label,
              }))}
            />
          </div>

          {loading ? (
            <PageSpinner label="Calculando actividad" />
          ) : isEmpty ? (
            <EmptyState
              icon="activity"
              title="Aún no hay actividad"
              description="Completa una tarea, marca un hábito o termina una sesión de enfoque. Aquí aparecerá el progreso real, sin métricas inventadas."
            />
          ) : (
            <>
              <div className="activity-stats">
                <div className="stat-card">
                  <span className="stat-label">Completadas</span>
                  <span className="stat-value">{report.tasks.completed}</span>
                  <span className="stat-foot">en los últimos {report.days} días</span>
                </div>
                <div className="stat-card">
                  <span className="stat-label">Pendientes</span>
                  <span className="stat-value">{report.tasks.pending}</span>
                  <span className="stat-foot">
                    {report.tasks.overdue > 0
                      ? `${report.tasks.overdue} vencida(s)`
                      : "sin vencidas"}
                  </span>
                </div>
                <div className="stat-card">
                  <span className="stat-label">Enfoque</span>
                  <span className="stat-value">
                    {formatDuration(report.focus.totalSeconds)}
                  </span>
                  <span className="stat-foot">
                    {report.focus.completedSessions}/{report.focus.sessions} sesión(es)
                  </span>
                </div>
                <div className="stat-card">
                  <span className="stat-label">Hábitos</span>
                  <span className="stat-value">{totalHabitMarks}</span>
                  <span className="stat-foot">marcas en el periodo</span>
                </div>
              </div>

              <Section
                title="Día a día"
                description="Tareas completadas y minutos de enfoque reales."
                action={<Badge tone="neutral">{report.days} días</Badge>}
              >
                <div className="activity-chart" role="img" aria-label="Actividad diaria">
                  {report.daily.map((day) => {
                    const height = Math.round((day.tasksCompleted / maxTasks) * 100);
                    return (
                      <div
                        key={day.day}
                        className="activity-bar-wrap"
                        title={`${formatDayLabel(day.day)}: ${day.tasksCompleted} tarea(s), ${formatDuration(day.focusSeconds)} de enfoque, ${day.habitsCompleted} hábito(s)`}
                      >
                        <span className="activity-bar-track">
                          <span
                            className="activity-bar"
                            data-empty={day.tasksCompleted === 0}
                            style={{ height: `${Math.max(4, height)}%` }}
                          />
                        </span>
                        <span className="activity-bar-label">
                          {report.days <= 14
                            ? WEEKDAY_SHORT[weekdayIndex(day.day)]
                            : day.day.slice(8)}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </Section>

              <div className="activity-columns">
                <Section
                  title="Hábitos"
                  description="Porcentaje de días marcados dentro del periodo."
                >
                  {report.habits.length === 0 ? (
                    <p className="empty-inline">No hay hábitos activos.</p>
                  ) : (
                    <ul className="activity-habits">
                      {report.habits.map((habit) => (
                        <li key={habit.id} className="activity-habit">
                          <span
                            className="habit-swatch"
                            style={{ color: habit.color, background: habit.color }}
                          />
                          <div className="activity-habit-copy">
                            <div className="activity-habit-head">
                              <span className="activity-habit-name">{habit.name}</span>
                              <span className="activity-habit-rate">
                                {habit.daysCompleted}/{habit.daysInRange} ·{" "}
                                {habit.rate.toFixed(1)}%
                              </span>
                            </div>
                            <span className="activity-habit-track">
                              <span
                                className="activity-habit-fill"
                                style={{
                                  width: `${Math.max(0, Math.min(100, habit.rate))}%`,
                                  background: habit.color,
                                }}
                              />
                            </span>
                            <span className="activity-habit-foot">
                              Racha actual: {habit.streak} día(s) · objetivo{" "}
                              {habit.targetPerWeek}/semana
                            </span>
                          </div>
                        </li>
                      ))}
                    </ul>
                  )}
                </Section>

                <Section title="Últimos días" description="El detalle más reciente.">
                  <ul className="activity-day-list">
                    {[...report.daily]
                      .slice(-7)
                      .reverse()
                      .map((day) => (
                        <li key={day.day} className="activity-day-row">
                          <span className="activity-day-name">
                            {formatDayLabel(day.day)}
                          </span>
                          <span className="activity-day-values">
                            <span>
                              <Icon name="tasks" size={12} /> {day.tasksCompleted}
                            </span>
                            <span>
                              <Icon name="focus" size={12} />{" "}
                              {formatDuration(day.focusSeconds)}
                            </span>
                            <span>
                              <Icon name="habits" size={12} /> {day.habitsCompleted}
                            </span>
                          </span>
                        </li>
                      ))}
                  </ul>
                </Section>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
