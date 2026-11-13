import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { KeyboardEvent, MouseEvent, ReactNode } from "react";
import { Icon, type IconName } from "@/components/Icon";
import { AppError, searchApi } from "@/lib/bridge";
import { formatDayLabel, relativeTime } from "@/lib/time";
import type {
  SearchHabitHit,
  SearchMemoryHit,
  SearchMessageHit,
  SearchResults,
  SearchTaskHit,
} from "@/lib/types";

export type SearchHit =
  | { kind: "task"; data: SearchTaskHit }
  | { kind: "habit"; data: SearchHabitHit }
  | { kind: "memory"; data: SearchMemoryHit }
  | { kind: "message"; data: SearchMessageHit };

const EMPTY: SearchResults = { tasks: [], habits: [], memories: [], messages: [] };

const GROUPS: { kind: SearchHit["kind"]; label: string; icon: IconName }[] = [
  { kind: "task", label: "Tareas", icon: "tasks" },
  { kind: "habit", label: "Hábitos", icon: "habits" },
  { kind: "memory", label: "Recuerdos", icon: "brain" },
  { kind: "message", label: "Mensajes", icon: "chat" },
];

const MEMORY_KIND: Record<string, string> = {
  preference: "Preferencia",
  fact: "Dato",
  temporary: "Temporal",
};

function truncate(text: string, max: number): string {
  const clean = text.replace(/\s+/g, " ").trim();
  return clean.length <= max ? clean : `${clean.slice(0, max - 1).trimEnd()}…`;
}

/** Resalta las palabras buscadas sin interpretar el texto como HTML. */
function highlight(text: string, query: string): ReactNode {
  const terms = query
    .trim()
    .split(/\s+/)
    .filter((term) => term.length >= 2);
  if (terms.length === 0) return text;

  const escaped = terms.map((term) => term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const parts = text.split(new RegExp(`(${escaped.join("|")})`, "gi"));
  return parts.map((part, index) =>
    index % 2 === 1 ? (
      <mark key={index} className="search-mark">
        {part}
      </mark>
    ) : (
      part
    ),
  );
}

function hitTitle(hit: SearchHit, query: string): ReactNode {
  switch (hit.kind) {
    case "task":
      return highlight(hit.data.title, query);
    case "habit":
      return highlight(hit.data.name, query);
    case "memory":
      return highlight(truncate(hit.data.content, 110), query);
    case "message":
      return highlight(truncate(hit.data.content, 130), query);
  }
}

function hitMeta(hit: SearchHit): string {
  switch (hit.kind) {
    case "task": {
      const due = hit.data.dueDate
        ? `${formatDayLabel(hit.data.dueDate)}${hit.data.dueTime ? ` · ${hit.data.dueTime}` : ""}`
        : "Sin fecha";
      return hit.data.status === "done" ? `Hecha · ${due}` : due;
    }
    case "habit":
      return hit.data.archived ? "Archivado" : "Hábito";
    case "memory":
      return MEMORY_KIND[hit.data.kind] ?? "Recuerdo";
    case "message": {
      const who = hit.data.role === "user" ? "Tú" : "Drako";
      const conversation = hit.data.conversationTitle || "Conversación";
      return `${who} · ${conversation} · ${relativeTime(hit.data.createdAt)}`;
    }
  }
}

function hitIcon(hit: SearchHit): IconName {
  switch (hit.kind) {
    case "task":
      return "tasks";
    case "habit":
      return "habits";
    case "memory":
      return "brain";
    case "message":
      return "chat";
  }
}

export function CommandPalette({
  open,
  onClose,
  onOpen,
}: {
  open: boolean;
  onClose: () => void;
  onOpen: (hit: SearchHit) => void;
}) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<SearchResults>(EMPTY);
  const [active, setActive] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const hits = useMemo<SearchHit[]>(
    () => [
      ...results.tasks.map((data) => ({ kind: "task" as const, data })),
      ...results.habits.map((data) => ({ kind: "habit" as const, data })),
      ...results.memories.map((data) => ({ kind: "memory" as const, data })),
      ...results.messages.map((data) => ({ kind: "message" as const, data })),
    ],
    [results],
  );

  const groups = useMemo(() => {
    let index = 0;
    return GROUPS.map((group) => {
      const items: { hit: SearchHit; index: number }[] = [];
      for (const hit of hits) {
        if (hit.kind === group.kind) items.push({ hit, index: index++ });
      }
      return { ...group, items };
    }).filter((group) => group.items.length > 0);
  }, [hits]);

  const total = hits.length;
  const trimmed = query.trim();

  // Cada apertura empieza limpia y con el cursor listo para escribir.
  useEffect(() => {
    if (!open) return;
    setQuery("");
    setResults(EMPTY);
    setActive(0);
    setLoading(false);
    setError(null);
    const timer = window.setTimeout(() => inputRef.current?.focus(), 0);
    return () => window.clearTimeout(timer);
  }, [open]);

  // Espera breve para no lanzar una consulta por cada tecla.
  useEffect(() => {
    if (!open) return;
    if (trimmed.length < 2) {
      setResults(EMPTY);
      setLoading(false);
      setError(null);
      setActive(0);
      return;
    }

    let alive = true;
    setLoading(true);
    const timer = window.setTimeout(() => {
      searchApi
        .all(trimmed)
        .then((found) => {
          if (!alive) return;
          setResults(found);
          setActive(0);
          setError(null);
        })
        .catch((err) => {
          if (!alive) return;
          setResults(EMPTY);
          setError(err instanceof AppError ? err.message : "No se pudo buscar.");
        })
        .finally(() => {
          if (alive) setLoading(false);
        });
    }, 140);

    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [open, trimmed]);

  // Mantén visible el resultado seleccionado al mover con el teclado.
  useEffect(() => {
    if (!open) return;
    const node = listRef.current?.querySelector<HTMLElement>(`[data-index="${active}"]`);
    node?.scrollIntoView({ block: "nearest" });
  }, [active, open, groups.length]);

  const handleKey = useCallback(
    (event: KeyboardEvent<HTMLInputElement>) => {
      if (event.key === "ArrowDown") {
        event.preventDefault();
        if (total > 0) setActive((current) => (current + 1) % total);
      } else if (event.key === "ArrowUp") {
        event.preventDefault();
        if (total > 0) setActive((current) => (current - 1 + total) % total);
      } else if (event.key === "Enter") {
        event.preventDefault();
        const hit = hits[active];
        if (hit) onOpen(hit);
      } else if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      }
    },
    [active, hits, onClose, onOpen, total],
  );

  const backdropDown = (event: MouseEvent<HTMLDivElement>) => {
    if (event.target === event.currentTarget) onClose();
  };

  if (!open) return null;

  return (
    <div className="palette-backdrop" role="presentation" onMouseDown={backdropDown}>
      <div className="palette" role="dialog" aria-modal="true" aria-label="Búsqueda global">
        <div className="palette-input-row">
          <Icon name="search" size={17} className="palette-input-icon" />
          <input
            ref={inputRef}
            className="palette-input"
            type="text"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={handleKey}
            placeholder="Buscar tareas, hábitos, recuerdos y mensajes…"
            aria-label="Buscar en Drako"
            aria-controls="palette-results"
            autoComplete="off"
            spellCheck={false}
          />
          <kbd className="palette-kbd">Esc</kbd>
        </div>

        <div className="palette-results" id="palette-results" role="listbox" ref={listRef}>
          {trimmed.length < 2 ? (
            <p className="palette-empty">
              Escribe al menos dos letras. Todo se busca en tu base local.
            </p>
          ) : loading && total === 0 ? (
            <p className="palette-empty">Buscando…</p>
          ) : error ? (
            <p className="palette-empty is-error">{error}</p>
          ) : total === 0 ? (
            <p className="palette-empty">Nada coincide con «{trimmed}».</p>
          ) : (
            groups.map((group) => (
              <div className="palette-group" key={group.kind}>
                <div className="palette-group-label">
                  <Icon name={group.icon} size={11} />
                  {group.label}
                </div>
                {group.items.map(({ hit, index }) => (
                  <button
                    key={`${hit.kind}-${hit.data.id}`}
                    type="button"
                    role="option"
                    aria-selected={index === active}
                    data-index={index}
                    data-active={index === active}
                    className="palette-item"
                    onMouseEnter={() => setActive(index)}
                    onClick={() => onOpen(hit)}
                  >
                    <span className="palette-item-icon">
                      <Icon name={hitIcon(hit)} size={15} />
                    </span>
                    <span className="palette-item-copy">
                      <span className="palette-item-title">{hitTitle(hit, trimmed)}</span>
                      <span className="palette-item-meta">{hitMeta(hit)}</span>
                    </span>
                  </button>
                ))}
              </div>
            ))
          )}
        </div>

        <footer className="palette-footer">
          <span>
            <kbd>↑</kbd> <kbd>↓</kbd> navegar
          </span>
          <span>
            <kbd>Enter</kbd> abrir
          </span>
          <span className="palette-footer-brand">Drako busca en local</span>
        </footer>
      </div>
    </div>
  );
}
