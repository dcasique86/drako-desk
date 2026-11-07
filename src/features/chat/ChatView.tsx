import { useCallback, useEffect, useRef, useState } from "react";
import { Icon } from "@/components/Icon";
import { DrakoFace } from "@/components/DrakoFace";
import { useConfirm, useToast } from "@/components/Overlays";
import { Button, IconButton, PageSpinner, Spinner } from "@/components/ui";
import {
  AppError,
  chatApi,
  isDesktop,
  memoryApi,
  settingsApi,
} from "@/lib/bridge";
import type { AiConfig, ChatMessage, Conversation, Memory } from "@/lib/types";
import { formatTime, greeting, relativeTime } from "@/lib/time";
import type { ViewId } from "@/app/navigation";

const SUGGESTIONS = [
  "Organiza mi día en tres prioridades claras.",
  "¿Qué hábito me conviene reforzar esta semana?",
  "Ayúdame a escribir un correo breve y directo.",
  "Explícame algo complejo como si tuviera cinco minutos.",
];

const MEMORY_KIND_LABEL: Record<string, string> = {
  preference: "Preferencia",
  fact: "Dato",
  temporary: "Temporal",
};

export function ChatView({ onNavigate }: { onNavigate: (view: ViewId) => void }) {
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [draft, setDraft] = useState("");
  const [loading, setLoading] = useState(true);
  const [sending, setSending] = useState(false);
  const [config, setConfig] = useState<AiConfig | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [candidateGroup, setCandidateGroup] = useState<{
    conversationId: string;
    items: Memory[];
  } | null>(null);
  const [memoryBusy, setMemoryBusy] = useState<string | null>(null);

  const scrollRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const confirm = useConfirm();
  const toast = useToast();

  const loadConfig = useCallback(async () => {
    try {
      setConfig(await settingsApi.aiConfig());
    } catch {
      setConfig(null);
    }
  }, []);

  const loadConversations = useCallback(async () => {
    const list = await chatApi.conversations();
    setConversations(list);
    return list;
  }, []);

  const loadMessages = useCallback(async (conversationId: string) => {
    setMessages(await chatApi.messages(conversationId));
  }, []);

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const [list] = await Promise.all([loadConversations(), loadConfig()]);
        if (!alive) return;
        if (list[0]) {
          setActiveId(list[0].id);
          await loadMessages(list[0].id);
        }
      } catch (err) {
        toast.push(err instanceof AppError ? err.message : "No se pudo cargar el chat", "danger");
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Los candidatos de memoria llegan después de la respuesta, cuando la
  // extracción terminó. Nunca se confirman solos: se muestran aquí.
  useEffect(() => {
    let alive = true;
    let unlisten: (() => void) | undefined;
    void memoryApi
      .onCandidates((event) => {
        if (!alive) return;
        setCandidateGroup((current) => {
          if (!current || current.conversationId !== event.conversationId) {
            return { conversationId: event.conversationId, items: event.candidates };
          }
          const seen = new Set(current.items.map((item) => item.id));
          return {
            conversationId: event.conversationId,
            items: [
              ...current.items,
              ...event.candidates.filter((item) => !seen.has(item.id)),
            ],
          };
        });
      })
      .then((off) => {
        if (alive) unlisten = off;
        else off();
      });
    return () => {
      alive = false;
      unlisten?.();
    };
  }, []);

  useEffect(() => {
    const node = scrollRef.current;
    if (!node) return;
    node.scrollTo({ top: node.scrollHeight, behavior: messages.length > 0 ? "smooth" : "auto" });
  }, [messages, sending]);

  const removeCandidate = (id: string) => {
    setCandidateGroup((current) => {
      if (!current) return current;
      const items = current.items.filter((item) => item.id !== id);
      return items.length > 0 ? { ...current, items } : null;
    });
  };

  const confirmCandidate = async (memory: Memory) => {
    if (memoryBusy) return;
    setMemoryBusy(memory.id);
    try {
      await memoryApi.confirm(memory.id);
      removeCandidate(memory.id);
      toast.push("Recuerdo guardado", "success");
    } catch (err) {
      toast.push(
        err instanceof AppError ? err.message : "No se pudo guardar el recuerdo",
        "danger",
      );
    } finally {
      setMemoryBusy(null);
    }
  };

  const discardCandidate = async (memory: Memory) => {
    if (memoryBusy) return;
    setMemoryBusy(memory.id);
    try {
      await memoryApi.discard(memory.id);
      removeCandidate(memory.id);
    } catch (err) {
      toast.push(
        err instanceof AppError ? err.message : "No se pudo descartar el recuerdo",
        "danger",
      );
    } finally {
      setMemoryBusy(null);
    }
  };

  const autoGrow = () => {
    const node = textareaRef.current;
    if (!node) return;
    node.style.height = "auto";
    node.style.height = `${Math.min(node.scrollHeight, 180)}px`;
  };

  const handleSend = async () => {
    const content = draft.trim();
    if (!content || sending) return;

    if (!isDesktop) {
      setError("El chat necesita la aplicación de escritorio y un proveedor de IA configurado.");
      return;
    }
    if (!config?.hasKey || config.provider === "none") {
      setError("Todavía no hay un proveedor de IA configurado. Puedes hacerlo en Ajustes.");
      return;
    }

    setDraft("");
    setSending(true);
    setErrorMessage(null);
    if (textareaRef.current) textareaRef.current.style.height = "auto";

    const optimistic: ChatMessage = {
      id: `local-${Date.now()}`,
      conversationId: activeId ?? "",
      role: "user",
      content,
      createdAt: new Date().toISOString(),
    };
    setMessages((current) => [...current, optimistic]);

    try {
      let conversationId = activeId;
      if (!conversationId) {
        const created = await chatApi.createConversation(content.slice(0, 48));
        conversationId = created.id;
        setActiveId(conversationId);
        setConversations(await loadConversations());
      }
      const result = await chatApi.send(conversationId, content);
      setMessages((current) => [
        ...current.filter((message) => message.id !== optimistic.id),
        result.userMessage,
        result.assistantMessage,
      ]);
      setConversations(await loadConversations());
    } catch (err) {
      const appError = err instanceof AppError ? err : null;
      setErrorMessage(appError?.message ?? "No se pudo completar la respuesta.");
      if (activeId) await loadMessages(activeId).catch(() => undefined);
      else setMessages((current) => current.filter((message) => message.id !== optimistic.id));
    } finally {
      setSending(false);
      textareaRef.current?.focus();
    }
  };

  const startNewConversation = () => {
    setActiveId(null);
    setMessages([]);
    setDraft("");
    setErrorMessage(null);
    setCandidateGroup(null);
    setHistoryOpen(false);
    textareaRef.current?.focus();
  };

  const openConversation = async (id: string) => {
    setActiveId(id);
    setHistoryOpen(false);
    setErrorMessage(null);
    setLoading(true);
    try {
      await loadMessages(id);
    } finally {
      setLoading(false);
    }
  };

  const removeConversation = async (id: string) => {
    const ok = await confirm({
      title: "Eliminar conversación",
      description: "Se borrarán todos los mensajes de esta conversación. Esta acción no se puede deshacer.",
      confirmLabel: "Eliminar",
      tone: "danger",
    });
    if (!ok) return;
    await chatApi.deleteConversation(id);
    const list = await loadConversations();
    if (activeId === id) {
      const next = list[0];
      setActiveId(next?.id ?? null);
      setMessages([]);
      if (next) await loadMessages(next.id);
    }
    toast.push("Conversación eliminada", "success");
  };

  const removeMessage = async (id: string) => {
    const ok = await confirm({
      title: "Eliminar mensaje",
      description: "El mensaje se borrará de tu historial local. No se puede deshacer.",
      confirmLabel: "Eliminar",
      tone: "danger",
    });
    if (!ok) return;
    await chatApi.deleteMessage(id);
    if (activeId) await loadMessages(activeId);
  };

  const providerLabel =
    config && config.provider !== "none" && config.model
      ? config.model
      : "Sin proveedor";

  const visibleCandidates =
    candidateGroup && candidateGroup.conversationId === activeId
      ? candidateGroup.items
      : [];

  const setError = (message: string) => setErrorMessage(message);

  if (loading) {
    return (
      <div className="view">
        <div className="view-body">
          <PageSpinner label="Abriendo conversaciones" />
        </div>
      </div>
    );
  }

  return (
    <div className="view chat-view">
      <header className="view-header">
        <div className="view-header-main">
          <span className="view-eyebrow">Conversación</span>
          <h1 className="view-title">Chat</h1>
        </div>
        <div className="view-actions">
          <button
            type="button"
            className={`model-chip ${config?.hasKey ? "is-ready" : ""}`}
            onClick={() => onNavigate("settings")}
            title="Configurar proveedor de IA"
          >
            <Icon name="sparkles" size={13} />
            <span>{providerLabel}</span>
            <span className="model-dot" />
          </button>
          <Button variant="ghost" icon="clock" size="sm" onClick={() => setHistoryOpen((open) => !open)}>
            Historial
          </Button>
          <Button variant="secondary" icon="plus" size="sm" onClick={startNewConversation}>
            Nueva
          </Button>
        </div>
      </header>

      {historyOpen ? (
        <div className="chat-history-panel animate-in">
          <div className="chat-history-head">
            <span>Conversaciones</span>
            <IconButton icon="x" label="Cerrar historial" onClick={() => setHistoryOpen(false)} />
          </div>
          {conversations.length === 0 ? (
            <p className="chat-history-empty">Todavía no hay conversaciones guardadas.</p>
          ) : (
            <ul className="chat-history-list">
              {conversations.map((conversation) => (
                <li key={conversation.id}>
                  <button
                    type="button"
                    className="chat-history-item"
                    data-active={conversation.id === activeId}
                    onClick={() => void openConversation(conversation.id)}
                  >
                    <div className="grow">
                      <div className="truncate">{conversation.title}</div>
                      <div className="chat-history-time">{relativeTime(conversation.updatedAt)}</div>
                    </div>
                    <IconButton
                      icon="trash"
                      label="Eliminar conversación"
                      size={14}
                      onClick={(event) => {
                        event.stopPropagation();
                        void removeConversation(conversation.id);
                      }}
                    />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : null}

      <div className="chat-scroll" ref={scrollRef}>
        {messages.length === 0 ? (
          <div className="chat-empty">
            <div className="chat-empty-emblem">
              <DrakoFace mood="happy" size={72} alt="" />
            </div>
            <h2 className="chat-empty-title">{greeting()}, soy Drako.</h2>
            <p className="chat-empty-text">
              Estoy aquí para pensar contigo: ordenar el día, resolver dudas o simplemente
              conversar. Escríbeme lo que tengas en la cabeza.
            </p>
            <div className="chat-suggestions">
              {SUGGESTIONS.map((suggestion) => (
                <button
                  key={suggestion}
                  type="button"
                  className="suggestion"
                  onClick={() => {
                    setDraft(suggestion);
                    textareaRef.current?.focus();
                  }}
                >
                  {suggestion}
                </button>
              ))}
            </div>
          </div>
        ) : (
          <div className="chat-thread">
            {messages.map((message) => (
              <article key={message.id} className={`message message-${message.role}`}>
                {message.role === "assistant" ? (
                  <div className="message-avatar" aria-hidden="true">
                    <DrakoFace mood="neutral" size={22} alt="" />
                  </div>
                ) : null}
                <div className="message-column">
                  <div className="message-meta">
                    <span>{message.role === "assistant" ? "Drako" : "Tú"}</span>
                    <span className="message-time">{formatTime(message.createdAt)}</span>
                  </div>
                  <div className="message-body selectable">{message.content}</div>
                  <div className="message-tools">
                    <button
                      type="button"
                      className="message-tool"
                      onClick={() => {
                        void navigator.clipboard.writeText(message.content);
                        toast.push("Mensaje copiado", "success");
                      }}
                    >
                      Copiar
                    </button>
                    <button
                      type="button"
                      className="message-tool"
                      onClick={() => void removeMessage(message.id)}
                    >
                      Eliminar
                    </button>
                  </div>
                </div>
              </article>
            ))}

            {sending ? (
              <article className="message message-assistant">
                <div className="message-avatar" aria-hidden="true">
                  <DrakoFace mood="thinking" size={22} alt="" />
                </div>
                <div className="message-column">
                  <div className="message-meta">
                    <span>Drako</span>
                  </div>
                  <div className="message-typing">
                    <Spinner size={13} />
                    <span>pensando…</span>
                  </div>
                </div>
              </article>
            ) : null}
          </div>
        )}
      </div>

      <div className="chat-composer-area">
        {visibleCandidates.length > 0 ? (
          <div className="memory-suggestions animate-in">
            <div className="memory-suggestions-head">
              <span className="memory-suggestions-icon">
                <Icon name="brain" size={15} />
              </span>
              <div className="grow">
                <strong>¿Quieres que lo recuerde?</strong>
                <span>
                  Drako detectó algo útil para próximas conversaciones. Se guarda solo si lo
                  confirmas.
                </span>
              </div>
              <button
                type="button"
                className="memory-suggestions-hide"
                onClick={() => setCandidateGroup(null)}
              >
                Ahora no
              </button>
            </div>
            <ul className="memory-suggestions-list">
              {visibleCandidates.map((memory) => (
                <li key={memory.id} className="memory-suggestion">
                  <div className="memory-suggestion-copy">
                    <span className="memory-suggestion-kind">
                      {MEMORY_KIND_LABEL[memory.kind] ?? "Recuerdo"}
                      {memory.expiresAt ? ` · hasta ${memory.expiresAt}` : ""}
                    </span>
                    <p className="selectable">{memory.content}</p>
                  </div>
                  <div className="memory-suggestion-actions">
                    <Button
                      variant="secondary"
                      size="sm"
                      icon="check"
                      loading={memoryBusy === memory.id}
                      onClick={() => void confirmCandidate(memory)}
                      disabled={memoryBusy !== null && memoryBusy !== memory.id}
                    >
                      Guardar
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => void discardCandidate(memory)}
                      disabled={memoryBusy !== null && memoryBusy !== memory.id}
                    >
                      Descartar
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
          </div>
        ) : null}

        {errorMessage ? (
          <div className="inline-alert">
            <Icon name="alert" size={15} />
            <div className="grow">{errorMessage}</div>
            <button type="button" className="inline-alert-action" onClick={() => onNavigate("settings")}>
              Abrir ajustes
            </button>
            <IconButton icon="x" label="Descartar aviso" size={14} onClick={() => setErrorMessage(null)} />
          </div>
        ) : null}

        {!config?.hasKey && isDesktop ? (
          <div className="inline-hint">
            <Icon name="key" size={14} />
            <span>
              Añade tu clave de OpenAI en Ajustes para activar las respuestas. Se guarda en el
              Administrador de credenciales de Windows, nunca en el código.
            </span>
          </div>
        ) : null}

        <div className="composer">
          <textarea
            ref={textareaRef}
            className="composer-input"
            placeholder="Escribe a Drako…"
            rows={1}
            value={draft}
            onChange={(event) => {
              setDraft(event.target.value);
              autoGrow();
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.shiftKey) {
                event.preventDefault();
                void handleSend();
              }
            }}
          />
          <div className="composer-bar">
            <div className="composer-hints">
              <span className="composer-hint">
                <Icon name="command" size={12} /> Enter envía · Shift+Enter salto
              </span>
              <span className="composer-hint is-muted" title="La captura de voz llegará en una fase posterior">
                <Icon name="mic" size={12} /> Voz: pendiente
              </span>
            </div>
            <button
              type="button"
              className="send-btn"
              onClick={() => void handleSend()}
              disabled={!draft.trim() || sending}
              aria-label="Enviar mensaje"
            >
              <Icon name="send" size={16} />
            </button>
          </div>
        </div>
        <p className="composer-disclaimer">
          Drako puede equivocarse. Verifica la información importante.
        </p>
      </div>
    </div>
  );
}
