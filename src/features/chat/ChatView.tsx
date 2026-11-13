import { useCallback, useEffect, useRef, useState } from "react";
import { Icon } from "@/components/Icon";
import { DrakoFace, drakoMood } from "@/components/DrakoFace";
import { useConfirm, useToast } from "@/components/Overlays";
import { Button, IconButton, PageSpinner, Spinner } from "@/components/ui";
import {
  AppError,
  chatApi,
  isDesktop,
  memoryApi,
  settingsApi,
  voiceApi,
} from "@/lib/bridge";
import type {
  AiConfig,
  ChatMessage,
  Conversation,
  Memory,
  VoicePhase,
} from "@/lib/types";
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

function formatVoiceTime(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${minutes}:${seconds.toString().padStart(2, "0")}`;
}

export function ChatView({
  onNavigate,
  conversationTarget,
}: {
  onNavigate: (view: ViewId) => void;
  conversationTarget?: { id: string; nonce: number } | null;
}) {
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

  // Dictado: el estado real vive en Rust; aquí solo se refleja.
  const [voicePhase, setVoicePhase] = useState<VoicePhase>("idle");
  const [voiceElapsed, setVoiceElapsed] = useState(0);
  const [voiceLevel, setVoiceLevel] = useState(0);
  const [voiceMax, setVoiceMax] = useState(60);
  const [voiceError, setVoiceError] = useState<AppError | null>(null);
  const [pendingClip, setPendingClip] = useState(false);
  const [transcribing, setTranscribing] = useState(false);

  // Lectura en voz alta: independiente del dictado.
  const [ttsEnabled, setTtsEnabled] = useState(false);
  const [speakingId, setSpeakingId] = useState<string | null>(null);

  const scrollRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const voiceSession = useRef(0);
  // Evita recargar dos veces la conversación que pide la paleta al montar.
  const handledOpen = useRef<number>(conversationTarget?.nonce ?? -1);
  const voicePhaseRef = useRef<VoicePhase>("idle");
  const transcribingRef = useRef(false);
  const finishVoiceRef = useRef<() => Promise<void>>(async () => {});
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

  const loadVoicePreferences = useCallback(async () => {
    try {
      const [all, status] = await Promise.all([settingsApi.all(), voiceApi.status()]);
      setTtsEnabled((all["voice.tts.enabled"] ?? "0") !== "0");
      voiceSession.current = status.session;
      setVoiceMax(status.maxSeconds);
      setVoicePhase(status.phase);
      setPendingClip(status.hasClip);
    } catch {
      // La voz es opcional: un fallo aquí no debe romper el chat.
    }
  }, []);

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const [list] = await Promise.all([
          loadConversations(),
          loadConfig(),
          loadVoicePreferences(),
        ]);
        if (!alive) return;
        const preferred = conversationTarget?.id ?? list[0]?.id;
        if (preferred) {
          setActiveId(preferred);
          await loadMessages(preferred);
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

  // Si el chat ya estaba abierto, la paleta no lo vuelve a montar: hay que
  // cambiar de conversación aquí. Al montar, el efecto de carga ya la eligió.
  useEffect(() => {
    if (!conversationTarget) return;
    if (handledOpen.current === conversationTarget.nonce) return;
    handledOpen.current = conversationTarget.nonce;
    setActiveId(conversationTarget.id);
    setHistoryOpen(false);
    setErrorMessage(null);
    void loadMessages(conversationTarget.id).catch(() => undefined);
  }, [conversationTarget, loadMessages]);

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

  // Eventos del dictado. El backend es la fuente de verdad: aquí solo se
  // refleja el nivel, el final (incluida la parada automática a los 60 s) y
  // los errores del micrófono.
  useEffect(() => {
    let alive = true;
    const unlisteners: (() => void)[] = [];
    const attach = (subscription: Promise<() => void>) => {
      void subscription.then((off) => {
        if (alive) unlisteners.push(off);
        else off();
      });
    };

    attach(
      voiceApi.onLevel((event) => {
        if (event.session !== voiceSession.current) return;
        setVoiceElapsed(event.elapsedMs);
        setVoiceLevel(event.level);
      }),
    );

    attach(
      voiceApi.onStopped((event) => {
        if (event.session !== voiceSession.current) return;
        setVoiceMax(event.status.maxSeconds);
        setPendingClip(event.status.hasClip);

        if (event.reason === "cancelled" || event.reason === "error") {
          setVoicePhase("idle");
          setVoiceElapsed(0);
          setVoiceLevel(0);
          return;
        }

        // El tope de 60 s detiene la grabación sola: hay que transcribir
        // igual que si el usuario hubiera pulsado detener.
        if (event.reason === "timeout" && voicePhaseRef.current === "recording") {
          setVoicePhase("processing");
          setVoiceLevel(0);
          void finishVoiceRef.current();
        }
      }),
    );

    attach(
      voiceApi.onError((event) => {
        if (event.session !== voiceSession.current) return;
        setVoicePhase("idle");
        setVoiceLevel(0);
        setVoiceError(new AppError(event.code, event.message));
      }),
    );

    attach(
      voiceApi.onSpeechEnded((event) => {
        setSpeakingId(null);
        if (event.error) toast.push(event.error, "danger");
      }),
    );

    return () => {
      alive = false;
      for (const off of unlisteners) off();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    voicePhaseRef.current = voicePhase;
  }, [voicePhase]);

  useEffect(() => {
    transcribingRef.current = transcribing;
  }, [transcribing]);

  // La cara acompaña al dictado: atenta mientras escucha, pensando mientras
  // transcribe. Es independiente de la lectura en voz alta.
  useEffect(() => {
    if (voicePhase === "recording") {
      drakoMood.hold("voice", "curious", 4);
    } else if (transcribing) {
      drakoMood.hold("voice", "thinking", 4);
    } else {
      drakoMood.clear("voice");
    }
    return () => drakoMood.clear("voice");
  }, [voicePhase, transcribing]);

  useEffect(() => {
    if (voicePhase === "recording") drakoMood.setLevel(voiceLevel);
  }, [voicePhase, voiceLevel]);

  // Mientras el TTS habla, la boca se mueve en todas las caras.
  useEffect(() => {
    if (speakingId) drakoMood.hold("tts", "neutral", 4);
    else drakoMood.clear("tts");
    return () => drakoMood.clear("tts");
  }, [speakingId]);

  // Al salir del chat, el micrófono se cierra y la voz se detiene. Un clip
  // pendiente de reintentar se conserva en memoria (nunca en disco).
  useEffect(() => {
    return () => {
      if (voicePhaseRef.current === "recording") {
        void voiceApi.cancel().catch(() => undefined);
      }
      void voiceApi.stopSpeaking().catch(() => undefined);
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

    // La cara reacciona antes de que llegue la respuesta: primero piensa y,
    // si el proveedor tarda, pasa a «procesando». La intención del mensaje
    // decide con qué cara contesta.
    const intent = drakoMood.moodForMessage(content);
    drakoMood.hold("chat", "thinking", 4);
    const processingTimer = window.setTimeout(() => {
      drakoMood.hold("chat", "processing", 4);
    }, 1200);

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

      drakoMood.clear("chat");
      const ttl = drakoMood.reactionMs(intent);
      if (ttl > 0) drakoMood.react(intent, ttl);
    } catch (err) {
      const appError = err instanceof AppError ? err : null;
      setErrorMessage(appError?.message ?? "No se pudo completar la respuesta.");
      if (activeId) await loadMessages(activeId).catch(() => undefined);
      else setMessages((current) => current.filter((message) => message.id !== optimistic.id));

      drakoMood.clear("chat");
      drakoMood.react("alert", 2600);
    } finally {
      window.clearTimeout(processingTimer);
      setSending(false);
      textareaRef.current?.focus();
    }
  };

  /* -------------------------- Dictado -------------------------- */

  const runTranscription = useCallback(async () => {
    if (transcribingRef.current) return;
    transcribingRef.current = true;
    setTranscribing(true);
    setVoiceError(null);

    try {
      const result = await voiceApi.transcribe();
      const text = result.text.trim();

      if (!text) {
        setVoiceError(
          new AppError("AI_EMPTY", "No se entendió el audio. Prueba a hablar más cerca del micrófono."),
        );
        setPendingClip(false);
      } else {
        // La transcripción se inserta en el borrador; nunca se envía sola.
        setDraft((current) => (current.trim() ? `${current.trimEnd()} ${text}` : text));
        setPendingClip(false);
        window.requestAnimationFrame(() => {
          const node = textareaRef.current;
          if (!node) return;
          node.style.height = "auto";
          node.style.height = `${Math.min(node.scrollHeight, 180)}px`;
          node.focus();
        });
      }
    } catch (err) {
      const appError =
        err instanceof AppError
          ? err
          : new AppError("VOICE_ERROR", "No se pudo transcribir el audio.");
      setVoiceError(appError);
      // El backend conserva el clip si el fallo fue del proveedor o de red.
      setPendingClip(appError.code !== "VOICE_NO_AUDIO");
    } finally {
      transcribingRef.current = false;
      setTranscribing(false);
      setVoicePhase("idle");
    }
  }, []);

  const finishVoice = useCallback(async () => {
    if (voicePhaseRef.current !== "recording") return;
    voicePhaseRef.current = "processing";
    setVoicePhase("processing");
    setVoiceLevel(0);

    let status: Awaited<ReturnType<typeof voiceApi.stop>> | null = null;
    try {
      status = await voiceApi.stop();
    } catch (err) {
      // Una parada automática pudo ganar la carrera: seguimos igualmente.
      if (err instanceof AppError && err.code !== "VOICE_NOT_RECORDING") {
        setVoiceError(err);
        setVoicePhase("idle");
        return;
      }
    }

    // Si la captura falló (micrófono desconectado, audio vacío…) no hay clip
    // que transcribir: se conserva el error real en lugar de sustituirlo.
    if (status && !status.hasClip) {
      setPendingClip(false);
      setVoicePhase("idle");
      setVoiceLevel(0);
      return;
    }

    await runTranscription();
  }, [runTranscription]);

  useEffect(() => {
    finishVoiceRef.current = finishVoice;
  }, [finishVoice]);

  const startVoice = async () => {
    if (voicePhase !== "idle" || transcribing) return;
    setVoiceError(null);

    if (!isDesktop) {
      setVoiceError(
        new AppError("NOT_DESKTOP", "El dictado necesita la aplicación de escritorio."),
      );
      return;
    }
    if (!config?.hasKey || config.provider === "none") {
      setVoiceError(
        new AppError(
          "NO_PROVIDER",
          "El dictado necesita un proveedor de IA configurado. Ve a Ajustes → Inteligencia artificial.",
        ),
      );
      return;
    }

    // Una grabación nueva descarta el clip pendiente: se pide permiso antes
    // para no perder audio que el usuario quizá quería reintentar.
    if (pendingClip) {
      const confirmed = await confirm({
        title: "¿Descartar el audio pendiente?",
        description:
          "Hay una grabación sin transcribir. Si empiezas otra, ese audio se borrará de la memoria y no se podrá recuperar.",
        confirmLabel: "Grabar de nuevo",
        tone: "danger",
      });
      if (!confirmed) return;
    }

    try {
      const status = await voiceApi.start();
      voiceSession.current = status.session;
      setVoiceMax(status.maxSeconds);
      setVoiceElapsed(0);
      setVoiceLevel(0);
      setPendingClip(false);
      setVoicePhase("recording");
    } catch (err) {
      setVoiceError(
        err instanceof AppError
          ? err
          : new AppError("VOICE_ERROR", "No se pudo iniciar la grabación."),
      );
    }
  };

  const toggleVoice = () => {
    if (voicePhase === "recording") void finishVoice();
    else if (voicePhase === "idle") void startVoice();
  };

  const cancelVoice = async () => {
    try {
      await voiceApi.cancel();
    } catch {
      // El estado local manda aunque el backend ya estuviera libre.
    }
    setVoicePhase("idle");
    setVoiceElapsed(0);
    setVoiceLevel(0);
    setPendingClip(false);
    setVoiceError(null);
  };

  /* ---------------------- Lectura en voz alta ---------------------- */

  const stopSpeaking = async () => {
    setSpeakingId(null);
    try {
      await voiceApi.stopSpeaking();
    } catch {
      // Detener nunca debe mostrar un error: la prioridad es el silencio.
    }
  };

  const toggleSpeak = async (message: ChatMessage) => {
    if (speakingId === message.id) {
      await stopSpeaking();
      return;
    }

    setSpeakingId(message.id);
    try {
      await voiceApi.speak(message.content);
    } catch (err) {
      setSpeakingId(null);
      toast.push(
        err instanceof AppError ? err.message : "No se pudo leer el mensaje",
        "danger",
      );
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
          {speakingId ? (
            <Button variant="ghost" icon="stop" size="sm" onClick={() => void stopSpeaking()}>
              Detener voz
            </Button>
          ) : null}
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
                    {message.role === "assistant" && ttsEnabled ? (
                      <button
                        type="button"
                        className="message-tool is-voice"
                        data-active={speakingId === message.id}
                        onClick={() => void toggleSpeak(message)}
                      >
                        <Icon name={speakingId === message.id ? "stop" : "volume"} size={12} />
                        {speakingId === message.id ? "Detener" : "Escuchar"}
                      </button>
                    ) : null}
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

        {voicePhase === "recording" || (voicePhase === "processing" && !transcribing) ? (
          <div className="voice-panel animate-in" data-state={voicePhase}>
            <span className="voice-pulse" aria-hidden="true" />
            <div className="voice-panel-copy">
              <strong>{voicePhase === "recording" ? "Grabando…" : "Preparando el audio…"}</strong>
              <span>
                {voicePhase === "recording"
                  ? `Al detener, el audio se envía a ${providerLabel} para transcribirlo. No se guarda en disco.`
                  : "Un momento."}
              </span>
            </div>
            <div className="voice-meter" aria-hidden="true">
              <span style={{ width: `${Math.round(voiceLevel * 100)}%` }} />
            </div>
            <span className="voice-timer">
              {formatVoiceTime(voiceElapsed)} / {formatVoiceTime(voiceMax * 1000)}
            </span>
            <IconButton
              icon="x"
              label="Cancelar grabación"
              size={14}
              onClick={() => void cancelVoice()}
            />
          </div>
        ) : null}

        {transcribing ? (
          <div className="voice-panel animate-in" data-state="processing">
            <Spinner size={14} />
            <div className="voice-panel-copy">
              <strong>Transcribiendo…</strong>
              <span>
                El audio se está enviando a {providerLabel}. Se borrará de la memoria al terminar.
              </span>
            </div>
          </div>
        ) : null}

        {voiceError ? (
          <div className="inline-alert">
            <Icon name="alert" size={15} />
            <div className="grow">{voiceError.message}</div>
            {voiceError.code === "PERMISSION_DENIED" ? (
              <button
                type="button"
                className="inline-alert-action"
                onClick={() => onNavigate("settings")}
              >
                Activar micrófono
              </button>
            ) : null}
            {pendingClip && voiceError.code !== "PERMISSION_DENIED" ? (
              <button
                type="button"
                className="inline-alert-action"
                onClick={() => void runTranscription()}
              >
                Reintentar
              </button>
            ) : null}
            {pendingClip ? (
              <button
                type="button"
                className="inline-alert-action"
                onClick={() => void cancelVoice()}
              >
                Descartar audio
              </button>
            ) : null}
            <IconButton
              icon="x"
              label="Descartar aviso"
              size={14}
              onClick={() => setVoiceError(null)}
            />
          </div>
        ) : null}

        {pendingClip && !voiceError && !transcribing ? (
          <div className="inline-hint">
            <Icon name="mic" size={14} />
            <span className="grow">Hay un audio pendiente de transcribir.</span>
            <button
              type="button"
              className="inline-alert-action"
              onClick={() => void runTranscription()}
            >
              Reintentar
            </button>
            <button
              type="button"
              className="inline-alert-action"
              onClick={() => void cancelVoice()}
            >
              Descartar
            </button>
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
              {ttsEnabled ? (
                <span className="composer-hint is-muted" title="Lectura en voz alta activada">
                  <Icon name="volume" size={12} /> Escuchar disponible
                </span>
              ) : null}
            </div>
            <button
              type="button"
              className="mic-btn"
              data-state={voicePhase}
              onClick={toggleVoice}
              disabled={transcribing || voicePhase === "processing"}
              aria-label={voicePhase === "recording" ? "Detener y transcribir" : "Dictar por voz"}
              title={
                voicePhase === "recording"
                  ? "Detener y transcribir"
                  : "Dictar por voz (el audio se envía al proveedor al detener)"
              }
            >
              {transcribing || voicePhase === "processing" ? (
                <Spinner size={14} />
              ) : (
                <Icon
                  name={voicePhase === "recording" ? "stop" : "mic"}
                  size={16}
                  filled={voicePhase === "recording"}
                />
              )}
            </button>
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
