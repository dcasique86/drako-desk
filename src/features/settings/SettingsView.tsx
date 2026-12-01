import { useEffect, useMemo, useState } from "react";
import { Icon } from "@/components/Icon";
import { useConfirm, useToast } from "@/components/Overlays";
import {
  Badge,
  Button,
  Field,
  IconButton,
  PageSpinner,
  Section,
  Switch,
  TextArea,
  TextInput,
} from "@/components/ui";
import {
  AppError,
  auditApi,
  backupApi,
  getAutostart,
  isDesktop,
  memoryApi,
  pcApi,
  permissionsApi,
  setAutostart,
  settingsApi,
  shortcutApi,
  voiceApi,
} from "@/lib/bridge";
import { PERMISSION_DEFINITIONS } from "@/lib/permissions";
import { formatDateTime, formatFullDate, relativeTime, todayKey } from "@/lib/time";
import type {
  ActionLogEntry,
  AiConfig,
  AiConnectionTest,
  AiModelInfo,
  BackupEntry,
  Memory,
  MemoryKind,
  PermissionKey,
  ShortcutStatus,
  SystemInfo,
  VoiceOption,
} from "@/lib/types";

export type SettingsTab = "general" | "ai" | "voice" | "memory" | "permissions" | "data";

const TABS: {
  id: SettingsTab;
  label: string;
  icon: "settings" | "sparkles" | "mic" | "brain" | "shield" | "memory";
}[] = [
  { id: "general", label: "General", icon: "settings" },
  { id: "ai", label: "Inteligencia artificial", icon: "sparkles" },
  { id: "voice", label: "Voz", icon: "mic" },
  { id: "memory", label: "Memoria", icon: "brain" },
  { id: "permissions", label: "Permisos", icon: "shield" },
  { id: "data", label: "Datos", icon: "memory" },
];

const PROVIDERS = [
  { value: "openai", label: "OpenAI", baseUrl: "https://api.openai.com/v1", model: "gpt-4o-mini" },
  { value: "compatible", label: "Compatible con OpenAI", baseUrl: "", model: "" },
  { value: "none", label: "Sin proveedor", baseUrl: "", model: "" },
];

const DENSITY_KEY = "ui.density";
const ISLAND_KEY = "island.enabled";
const CLOSE_BEHAVIOR_KEY = "app.closeBehavior";
const MEMORY_EXTRACTION_KEY = "ai.memoryExtraction";
const DIGEST_KEY = "island.digest.enabled";
const REMINDERS_KEY = "reminders.enabled";
const TTS_ENABLED_KEY = "voice.tts.enabled";
const TTS_VOICE_KEY = "voice.tts.voice";

const ACTION_KIND: Record<
  ActionLogEntry["kind"],
  { label: string; icon: "external" | "pc" | "folder" }
> = {
  open_path: { label: "Abrir ruta", icon: "external" },
  launch_app: { label: "Iniciar aplicación", icon: "pc" },
  list_dir: { label: "Explorar carpeta", icon: "folder" },
};

const ACTION_RESULT: Record<
  ActionLogEntry["result"],
  { label: string; tone: "success" | "warning" | "danger" }
> = {
  ok: { label: "Hecho", tone: "success" },
  denied: { label: "Denegado", tone: "warning" },
  error: { label: "Error", tone: "danger" },
};

/** Tamaño legible para las copias: KB hasta 1 MB y MB a partir de ahí. */
function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 KB";
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1).replace(".", ",")} MB`;
}

const MEMORY_KINDS: { value: MemoryKind; label: string; hint: string }[] = [
  { value: "preference", label: "Preferencia", hint: "Gustos y forma de trabajar" },
  { value: "fact", label: "Dato", hint: "Información permanente" },
  { value: "temporary", label: "Temporal", hint: "Contexto con caducidad" },
];

const MEMORY_KIND_LABEL: Record<string, string> = {
  preference: "Preferencia",
  fact: "Dato",
  temporary: "Temporal",
};

/** Resultado de probar un modelo concreto desde la lista. */
interface ModelProbe {
  ok: boolean;
  latencyMs: number;
  error?: string;
}

export function SettingsView({
  openTab,
}: {
  openTab?: { tab: SettingsTab; nonce: number } | null;
}) {
  const [tab, setTab] = useState<SettingsTab>(openTab?.tab ?? "general");
  const [settings, setSettings] = useState<Record<string, string>>({});
  const [config, setConfig] = useState<AiConfig | null>(null);
  const [provider, setProvider] = useState("none");
  const [model, setModel] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [savingConfig, setSavingConfig] = useState(false);
  const [savingKey, setSavingKey] = useState(false);
  const [autostart, setAutostartState] = useState(false);
  const [autostartSupported, setAutostartSupported] = useState(true);
  const [memories, setMemories] = useState<Memory[]>([]);
  const [newMemory, setNewMemory] = useState("");
  const [memoryKind, setMemoryKind] = useState<MemoryKind>("fact");
  const [memoryExpiry, setMemoryExpiry] = useState("");
  const [editingMemory, setEditingMemory] = useState<string | null>(null);
  const [editMemoryContent, setEditMemoryContent] = useState("");
  const [editMemoryKind, setEditMemoryKind] = useState<MemoryKind>("fact");
  const [editMemoryExpiry, setEditMemoryExpiry] = useState("");
  const [cleaningMemories, setCleaningMemories] = useState(false);
  const [permissions, setPermissions] = useState<Record<string, boolean>>({});
  const [actionLog, setActionLog] = useState<ActionLogEntry[]>([]);
  const [actionLogError, setActionLogError] = useState(false);
  const [clearingLog, setClearingLog] = useState(false);
  const [backups, setBackups] = useState<BackupEntry[]>([]);
  const [backupsError, setBackupsError] = useState(false);
  const [creatingBackup, setCreatingBackup] = useState(false);
  const [deletingBackup, setDeletingBackup] = useState<string | null>(null);
  const [restoringBackup, setRestoringBackup] = useState<string | null>(null);
  const [shortcut, setShortcut] = useState<ShortcutStatus | null>(null);
  const [info, setInfo] = useState<SystemInfo | null>(null);
  const [voices, setVoices] = useState<VoiceOption[]>([]);
  const [voiceSpeaking, setVoiceSpeaking] = useState(false);
  const [connection, setConnection] = useState<AiConnectionTest | null>(null);
  const [testing, setTesting] = useState(false);
  const [testingModel, setTestingModel] = useState<string | null>(null);
  const [modelResults, setModelResults] = useState<Record<string, ModelProbe>>({});
  const [models, setModels] = useState<AiModelInfo[]>([]);
  const [modelsError, setModelsError] = useState<string | null>(null);
  const [modelFilter, setModelFilter] = useState("");
  const [loading, setLoading] = useState(true);

  // La búsqueda global puede pedir una pestaña concreta (por ejemplo, Memoria).
  useEffect(() => {
    if (openTab?.tab) setTab(openTab.tab);
  }, [openTab]);

  const confirm = useConfirm();
  const toast = useToast();

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        let logFailed = false;
        const [all, aiConfig, perms, memoryList, systemInfo, log] = await Promise.all([
          settingsApi.all(),
          settingsApi.aiConfig(),
          permissionsApi.list(),
          memoryApi.list(),
          pcApi.systemInfo().catch(() => null),
          auditApi.list().catch(() => {
            logFailed = true;
            return [] as ActionLogEntry[];
          }),
        ]);
        if (!alive) return;
        setSettings(all);
        setConfig(aiConfig);
        setProvider(aiConfig.provider);
        setModel(aiConfig.model);
        setBaseUrl(aiConfig.baseUrl);
        setPermissions(perms);
        setMemories(memoryList);
        setInfo(systemInfo);
        setActionLog(log);
        setActionLogError(logFailed);

        if (isDesktop) {
          try {
            setAutostartState(await getAutostart());
          } catch {
            setAutostartSupported(false);
          }
          try {
            setShortcut(await shortcutApi.status());
          } catch {
            setShortcut(null);
          }
        } else {
          setAutostartSupported(false);
        }
      } catch (err) {
        toast.push(err instanceof AppError ? err.message : "No se pudo cargar la configuración", "danger");
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // El registro y las copias se refrescan al abrir la pestaña de Datos: así
  // reflejan lo hecho desde que se abrió Ajustes.
  useEffect(() => {
    if (tab !== "data") return;
    let alive = true;
    auditApi
      .list()
      .then((log) => {
        if (alive) {
          setActionLog(log);
          setActionLogError(false);
        }
      })
      .catch(() => {
        if (alive) setActionLogError(true);
      });
    backupApi
      .list()
      .then((list) => {
        if (alive) {
          setBackups(list);
          setBackupsError(false);
        }
      })
      .catch(() => {
        if (alive) setBackupsError(true);
      });
    return () => {
      alive = false;
    };
  }, [tab]);

  const clearActionLog = async () => {
    const ok = await confirm({
      title: "Borrar el registro de acciones",
      description:
        "Se borrarán todas las entradas guardadas en este equipo. Drako seguirá registrando las próximas acciones.",
      confirmLabel: "Borrar registro",
      tone: "danger",
    });
    if (!ok) return;

    setClearingLog(true);
    try {
      const removed = await auditApi.clear();
      setActionLog([]);
      toast.push(
        removed === 0
          ? "El registro ya estaba vacío"
          : `Registro borrado (${removed} ${removed === 1 ? "acción" : "acciones"})`,
        "success",
      );
    } catch (err) {
      toast.push(
        err instanceof AppError ? err.message : "No se pudo borrar el registro",
        "danger",
      );
    } finally {
      setClearingLog(false);
    }
  };

  const createBackup = async () => {
    setCreatingBackup(true);
    try {
      const entry = await backupApi.create();
      setBackups(await backupApi.list());
      setBackupsError(false);
      toast.push(`Copia creada (${formatBytes(entry.sizeBytes)})`, "success");
    } catch (err) {
      toast.push(
        err instanceof AppError ? err.message : "No se pudo crear la copia",
        "danger",
      );
    } finally {
      setCreatingBackup(false);
    }
  };

  const deleteBackup = async (entry: BackupEntry) => {
    const ok = await confirm({
      title: "Borrar copia de seguridad",
      description: `Se borrará ${entry.fileName}. Las demás copias no se tocan y la base de datos actual sigue igual.`,
      confirmLabel: "Borrar copia",
      tone: "danger",
    });
    if (!ok) return;

    setDeletingBackup(entry.path);
    try {
      await backupApi.remove(entry.path);
      setBackups(await backupApi.list());
      toast.push("Copia borrada", "success");
    } catch (err) {
      toast.push(
        err instanceof AppError ? err.message : "No se pudo borrar la copia",
        "danger",
      );
    } finally {
      setDeletingBackup(null);
    }
  };

  const openBackups = async () => {
    try {
      await backupApi.reveal();
    } catch (err) {
      toast.push(
        err instanceof AppError ? err.message : "No se pudo abrir la carpeta de copias",
        "danger",
      );
    }
  };

  const restoreBackup = async (entry: BackupEntry) => {
    const ok = await confirm({
      title: "Restaurar copia de seguridad",
      description: `Se sustituirá la base de datos actual por ${entry.fileName}. Antes se guarda una copia del estado actual, así que podrás volver atrás. La app se recargará al terminar.`,
      confirmLabel: "Restaurar copia",
      tone: "danger",
    });
    if (!ok) return;

    setRestoringBackup(entry.path);
    try {
      const result = await backupApi.restore(entry.path);
      toast.push(
        `Copia restaurada. El estado anterior quedó en ${result.safety.fileName}. Recargando…`,
        "success",
      );
      window.setTimeout(() => window.location.reload(), 1200);
    } catch (err) {
      toast.push(
        err instanceof AppError ? err.message : "No se pudo restaurar la copia",
        "danger",
      );
      setRestoringBackup(null);
    }
  };

  // Las voces de Windows se consultan solo al abrir la pestaña de voz:
  // lanzar PowerShell en cada visita a Ajustes no aporta nada.
  useEffect(() => {
    if (tab !== "voice" || !isDesktop) return;
    let alive = true;
    voiceApi
      .voices()
      .then((list) => {
        if (alive) setVoices(list);
      })
      .catch(() => {
        if (alive) setVoices([]);
      });
    return () => {
      alive = false;
    };
  }, [tab]);

  useEffect(() => {
    let alive = true;
    let unlisten: (() => void) | undefined;
    void voiceApi
      .onSpeechEnded(() => {
        if (alive) setVoiceSpeaking(false);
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

  const density = settings[DENSITY_KEY] ?? "comfortable";

  useEffect(() => {
    document.documentElement.dataset.density = density;
  }, [density]);

  const hasKey = config?.hasKey ?? false;

  const providerMeta = useMemo(
    () => PROVIDERS.find((item) => item.value === provider),
    [provider],
  );

  const filteredModels = useMemo(() => {
    const term = modelFilter.trim().toLowerCase();
    if (!term) return models;
    return models.filter((item) => item.id.toLowerCase().includes(term));
  }, [models, modelFilter]);

  const changeDensity = async (value: string) => {
    setSettings((current) => ({ ...current, [DENSITY_KEY]: value }));
    await settingsApi.set(DENSITY_KEY, value);
  };

  const islandEnabled = (settings[ISLAND_KEY] ?? "1") !== "0";
  const exitOnClose = (settings[CLOSE_BEHAVIOR_KEY] ?? "keep-island") === "exit";
  const memoryExtractionEnabled = (settings[MEMORY_EXTRACTION_KEY] ?? "1") !== "0";
  const digestEnabled = (settings[DIGEST_KEY] ?? "1") !== "0";
  const remindersEnabled = (settings[REMINDERS_KEY] ?? "1") !== "0";
  const ttsEnabled = (settings[TTS_ENABLED_KEY] ?? "0") !== "0";
  const ttsVoice = settings[TTS_VOICE_KEY] ?? "";
  const micPermission = Boolean(permissions["pc.microphone"]);

  const pendingMemories = memories.filter((memory) => memory.status === "pending");
  const confirmedMemories = memories.filter((memory) => memory.status !== "pending");
  const expiredMemories = memories.filter((memory) => memory.expired);

  const toggleIsland = async (enabled: boolean) => {
    const previous = settings[ISLAND_KEY] ?? "1";
    const value = enabled ? "1" : "0";
    setSettings((current) => ({ ...current, [ISLAND_KEY]: value }));
    try {
      await settingsApi.set(ISLAND_KEY, value);
      toast.push(enabled ? "Drako Island activada" : "Drako Island oculta", "success");
    } catch (err) {
      setSettings((current) => ({ ...current, [ISLAND_KEY]: previous }));
      toast.push(err instanceof AppError ? err.message : "No se pudo cambiar la isla", "danger");
    }
  };

  const toggleMemoryExtraction = async (enabled: boolean) => {
    const previous = settings[MEMORY_EXTRACTION_KEY] ?? "1";
    const value = enabled ? "1" : "0";
    setSettings((current) => ({ ...current, [MEMORY_EXTRACTION_KEY]: value }));
    try {
      await settingsApi.set(MEMORY_EXTRACTION_KEY, value);
      toast.push(
        enabled ? "Drako podrá proponer recuerdos" : "Extracción de memoria desactivada",
        "success",
      );
    } catch (err) {
      setSettings((current) => ({ ...current, [MEMORY_EXTRACTION_KEY]: previous }));
      toast.push(
        err instanceof AppError ? err.message : "No se pudo cambiar la extracción",
        "danger",
      );
    }
  };

  const toggleDigest = async (enabled: boolean) => {
    const previous = settings[DIGEST_KEY] ?? "1";
    const value = enabled ? "1" : "0";
    setSettings((current) => ({ ...current, [DIGEST_KEY]: value }));
    try {
      await settingsApi.set(DIGEST_KEY, value);
      toast.push(
        enabled ? "Resumen diario activado" : "Resumen diario desactivado",
        "success",
      );
    } catch (err) {
      setSettings((current) => ({ ...current, [DIGEST_KEY]: previous }));
      toast.push(
        err instanceof AppError ? err.message : "No se pudo cambiar el resumen",
        "danger",
      );
    }
  };

  const toggleReminders = async (enabled: boolean) => {
    const previous = settings[REMINDERS_KEY] ?? "1";
    const value = enabled ? "1" : "0";
    setSettings((current) => ({ ...current, [REMINDERS_KEY]: value }));
    try {
      await settingsApi.set(REMINDERS_KEY, value);
      toast.push(
        enabled ? "Recordatorios activados" : "Recordatorios desactivados",
        "success",
      );
    } catch (err) {
      setSettings((current) => ({ ...current, [REMINDERS_KEY]: previous }));
      toast.push(
        err instanceof AppError ? err.message : "No se pudo cambiar los recordatorios",
        "danger",
      );
    }
  };

  const toggleTts = async (enabled: boolean) => {
    const previous = settings[TTS_ENABLED_KEY] ?? "0";
    const value = enabled ? "1" : "0";
    setSettings((current) => ({ ...current, [TTS_ENABLED_KEY]: value }));
    try {
      await settingsApi.set(TTS_ENABLED_KEY, value);
      toast.push(
        enabled
          ? "Las respuestas mostrarán el botón «Escuchar»"
          : "Lectura en voz alta desactivada",
        "success",
      );
    } catch (err) {
      setSettings((current) => ({ ...current, [TTS_ENABLED_KEY]: previous }));
      toast.push(
        err instanceof AppError ? err.message : "No se pudo cambiar la lectura",
        "danger",
      );
    }
  };

  const changeTtsVoice = async (name: string) => {
    const previous = settings[TTS_VOICE_KEY] ?? "";
    setSettings((current) => ({ ...current, [TTS_VOICE_KEY]: name }));
    try {
      await settingsApi.set(TTS_VOICE_KEY, name);
    } catch (err) {
      setSettings((current) => ({ ...current, [TTS_VOICE_KEY]: previous }));
      toast.push(err instanceof AppError ? err.message : "No se pudo cambiar la voz", "danger");
    }
  };

  const testVoice = async () => {
    if (voiceSpeaking) {
      setVoiceSpeaking(false);
      try {
        await voiceApi.stopSpeaking();
      } catch {
        // Detener nunca debe convertirse en un error visible.
      }
      return;
    }

    setVoiceSpeaking(true);
    try {
      await voiceApi.speak(
        "Hola, soy Drako. Así suena mi voz cuando leo tus respuestas.",
      );
    } catch (err) {
      setVoiceSpeaking(false);
      toast.push(
        err instanceof AppError ? err.message : "No se pudo reproducir la voz",
        "danger",
      );
    }
  };

  const changeCloseBehavior = async (exit: boolean) => {
    const previous = settings[CLOSE_BEHAVIOR_KEY] ?? "keep-island";
    const value = exit ? "exit" : "keep-island";
    setSettings((current) => ({ ...current, [CLOSE_BEHAVIOR_KEY]: value }));
    try {
      await settingsApi.set(CLOSE_BEHAVIOR_KEY, value);
      toast.push(
        exit
          ? "Cerrar la ventana también cierra Drako"
          : "La isla seguirá activa al cerrar la ventana",
        "success",
      );
    } catch (err) {
      setSettings((current) => ({ ...current, [CLOSE_BEHAVIOR_KEY]: previous }));
      toast.push(err instanceof AppError ? err.message : "No se pudo cambiar el cierre", "danger");
    }
  };

  const toggleAutostart = async (enabled: boolean) => {
    try {
      await setAutostart(enabled);
      setAutostartState(enabled);
      toast.push(enabled ? "Drako arrancará con Windows" : "Inicio automático desactivado", "success");
    } catch (err) {
      toast.push(err instanceof AppError ? err.message : "No se pudo cambiar el inicio automático", "danger");
    }
  };

  const changeProvider = (value: string) => {
    setProvider(value);
    const preset = PROVIDERS.find((item) => item.value === value);
    if (preset && value === "openai") {
      setBaseUrl(preset.baseUrl);
      if (!model) setModel(preset.model);
    }
  };

  const saveAiConfig = async () => {
    setSavingConfig(true);
    try {
      const updated = await settingsApi.saveAiConfig({
        provider,
        model: model.trim() || providerMeta?.model || "",
        baseUrl: baseUrl.trim(),
      });
      setConfig(updated);
      setProvider(updated.provider);
      setModel(updated.model);
      setBaseUrl(updated.baseUrl);
      toast.push("Configuración de IA guardada", "success");
    } catch (err) {
      toast.push(err instanceof AppError ? err.message : "No se pudo guardar", "danger");
    } finally {
      setSavingConfig(false);
    }
  };

  const saveKey = async () => {
    const value = apiKey.trim();
    if (!value) return;
    setSavingKey(true);
    try {
      await settingsApi.setApiKey(provider === "none" ? "openai" : provider, value);
      setApiKey("");
      setConfig(await settingsApi.aiConfig());
      toast.push("Clave guardada en el Administrador de credenciales", "success");
    } catch (err) {
      toast.push(err instanceof AppError ? err.message : "No se pudo guardar la clave", "danger");
    } finally {
      setSavingKey(false);
    }
  };

  const clearKey = async () => {
    const ok = await confirm({
      title: "Eliminar clave de API",
      description: "Se borrará del Administrador de credenciales de Windows. El chat dejará de responder hasta que añadas otra.",
      confirmLabel: "Eliminar clave",
      tone: "danger",
    });
    if (!ok) return;
    await settingsApi.clearApiKey(provider === "none" ? "openai" : provider);
    setConfig(await settingsApi.aiConfig());
    setConnection(null);
    setModelResults({});
    toast.push("Clave eliminada", "success");
  };

  /** Prueba el modelo guardado o uno concreto de la lista. */
  const testConnection = async (target?: string) => {
    setTesting(true);
    setTestingModel(target ?? null);
    try {
      const result = await settingsApi.testConnection(target);
      setConnection(result);
      if (result.models.length > 0) setModels(result.models);
      setModelsError(result.modelsError);
      setModelResults((current) => ({
        ...current,
        [result.model]: {
          ok: result.ok,
          latencyMs: result.latencyMs,
          error: result.error ?? undefined,
        },
      }));
      if (result.ok) {
        toast.push(
          `${result.model} respondió en ${(result.latencyMs / 1000).toFixed(1)} s`,
          "success",
        );
      } else {
        toast.push(result.error ?? "El modelo no respondió", "danger");
      }
    } catch (err) {
      toast.push(
        err instanceof AppError ? err.message : "No se pudo probar la conexión",
        "danger",
      );
    } finally {
      setTesting(false);
      setTestingModel(null);
    }
  };

  /** Aplica un modelo de la lista a la configuración guardada. */
  const useModel = async (id: string) => {
    setModel(id);
    if (provider === "none") {
      toast.push("Modelo seleccionado. Guarda la configuración para aplicarlo.");
      return;
    }
    setSavingConfig(true);
    try {
      const updated = await settingsApi.saveAiConfig({
        provider,
        model: id,
        baseUrl: baseUrl.trim(),
      });
      setConfig(updated);
      setProvider(updated.provider);
      setModel(updated.model);
      setBaseUrl(updated.baseUrl);
      setConnection(null);
      toast.push(`Ahora se usa ${updated.model}`, "success");
    } catch (err) {
      toast.push(
        err instanceof AppError ? err.message : "No se pudo cambiar el modelo",
        "danger",
      );
    } finally {
      setSavingConfig(false);
    }
  };

  const addMemory = async () => {
    const value = newMemory.trim();
    if (!value) return;
    if (memoryKind === "temporary" && !memoryExpiry) {
      toast.push("Un recuerdo temporal necesita una fecha de caducidad.", "danger");
      return;
    }
    try {
      const created = await memoryApi.add(
        value,
        memoryKind,
        memoryKind === "temporary" ? memoryExpiry : null,
      );
      setMemories((current) => [created, ...current]);
      setNewMemory("");
      setMemoryExpiry("");
      toast.push("Recuerdo guardado en la memoria local", "success");
    } catch (err) {
      toast.push(
        err instanceof AppError ? err.message : "No se pudo guardar el recuerdo",
        "danger",
      );
    }
  };

  const confirmMemory = async (memory: Memory) => {
    try {
      const updated = await memoryApi.confirm(memory.id);
      setMemories((current) =>
        current.map((item) => (item.id === updated.id ? updated : item)),
      );
      toast.push("Recuerdo confirmado", "success");
    } catch (err) {
      toast.push(
        err instanceof AppError ? err.message : "No se pudo confirmar el recuerdo",
        "danger",
      );
    }
  };

  const discardMemory = async (memory: Memory) => {
    try {
      await memoryApi.discard(memory.id);
      setMemories((current) => current.filter((item) => item.id !== memory.id));
      toast.push("Candidato descartado", "success");
    } catch (err) {
      toast.push(
        err instanceof AppError ? err.message : "No se pudo descartar el candidato",
        "danger",
      );
    }
  };

  const beginEditMemory = (memory: Memory) => {
    setEditingMemory(memory.id);
    setEditMemoryContent(memory.content);
    setEditMemoryKind((memory.kind as MemoryKind) ?? "fact");
    setEditMemoryExpiry(memory.expiresAt ?? "");
  };

  const saveMemory = async (memory: Memory) => {
    const value = editMemoryContent.trim();
    if (!value) return;
    if (editMemoryKind === "temporary" && !editMemoryExpiry) {
      toast.push("Un recuerdo temporal necesita una fecha de caducidad.", "danger");
      return;
    }
    try {
      const updated = await memoryApi.update(memory.id, {
        content: value,
        kind: editMemoryKind,
        expiresAt: editMemoryKind === "temporary" ? editMemoryExpiry : null,
        clearExpiresAt: editMemoryKind !== "temporary",
      });
      setMemories((current) =>
        current.map((item) => (item.id === updated.id ? updated : item)),
      );
      setEditingMemory(null);
      toast.push("Recuerdo actualizado", "success");
    } catch (err) {
      toast.push(
        err instanceof AppError ? err.message : "No se pudo actualizar el recuerdo",
        "danger",
      );
    }
  };

  const removeMemory = async (memory: Memory) => {
    await memoryApi.remove(memory.id);
    setMemories((current) => current.filter((item) => item.id !== memory.id));
    if (editingMemory === memory.id) setEditingMemory(null);
  };

  const cleanupExpiredMemories = async () => {
    const ok = await confirm({
      title: "Borrar recuerdos caducados",
      description: `Se eliminarán ${expiredMemories.length} recuerdo(s) temporales que ya caducaron.`,
      confirmLabel: "Borrar",
      tone: "danger",
    });
    if (!ok) return;
    setCleaningMemories(true);
    try {
      const removed = await memoryApi.cleanupExpired();
      setMemories(await memoryApi.list());
      toast.push(`${removed} recuerdo(s) eliminado(s)`, "success");
    } catch (err) {
      toast.push(
        err instanceof AppError ? err.message : "No se pudo limpiar la memoria",
        "danger",
      );
    } finally {
      setCleaningMemories(false);
    }
  };

  const togglePermission = async (key: PermissionKey, granted: boolean) => {
    const definition = PERMISSION_DEFINITIONS.find((item) => item.key === key);
    if (granted && definition?.requiresConfirmation) {
      const ok = await confirm({
        title: `Activar «${definition.label}»`,
        description: definition.description,
        confirmLabel: "Activar",
        tone: definition.risk === "high" ? "danger" : "primary",
      });
      if (!ok) return;
    }
    await permissionsApi.set(key, granted);
    setPermissions((current) => ({ ...current, [key]: granted }));
  };

  const copy = async (value: string) => {
    await navigator.clipboard.writeText(value);
    toast.push("Copiado", "success");
  };

  const openDataFolder = async () => {
    if (!info) return;
    const ok = await confirm({
      title: "Abrir carpeta de datos",
      description: (
        <>
          Se abrirá el Explorador en <span className="mono selectable">{info.dataDir}</span>
        </>
      ),
      confirmLabel: "Abrir",
    });
    if (!ok) return;
    try {
      await pcApi.openPath(info.dataDir);
    } catch (err) {
      toast.push(err instanceof AppError ? err.message : "No se pudo abrir la carpeta", "danger");
    }
  };

  if (loading) {
    return (
      <div className="view">
        <div className="view-body">
          <PageSpinner label="Cargando ajustes" />
        </div>
      </div>
    );
  }

  return (
    <div className="view">
      <header className="view-header">
        <div className="view-header-main">
          <span className="view-eyebrow">Configuración</span>
          <h1 className="view-title">Ajustes</h1>
          <p className="view-subtitle">Todo lo que Drako puede hacer, y lo que no.</p>
        </div>
      </header>

      <div className="view-body">
        <div className="settings-layout">
          <nav className="settings-tabs" aria-label="Secciones de ajustes">
            {TABS.map((item) => (
              <button
                key={item.id}
                type="button"
                className="settings-tab"
                data-active={tab === item.id}
                onClick={() => setTab(item.id)}
              >
                <Icon name={item.icon} size={15} />
                <span>{item.label}</span>
              </button>
            ))}
          </nav>

          <div className="settings-panel">
            {tab === "general" ? (
              <div className="settings-stack">
                <Section title="Arranque" description="Cómo y cuándo se abre Drako.">
                  <Switch
                    label="Iniciar con Windows"
                    description={
                      autostartSupported
                        ? "Al encender el equipo aparece solo Drako Island. La ventana principal se abre cuando la pides."
                        : "Solo disponible en la aplicación de escritorio instalada."
                    }
                    checked={autostart}
                    disabled={!autostartSupported}
                    onChange={(checked) => void toggleAutostart(checked)}
                  />
                </Section>

                <Section title="Isla" description="La mascota que vive sobre el escritorio.">
                  <Switch
                    label="Mostrar Drako Island"
                    description="Una píldora siempre encima con Drako dentro. Un clic abre la ventana principal."
                    checked={islandEnabled}
                    onChange={(checked) => void toggleIsland(checked)}
                  />
                  <Switch
                    label="Cerrar también la isla"
                    description="Si lo desactivas, cerrar la ventana principal deja la isla viva y puedes volver desde ella."
                    checked={exitOnClose}
                    onChange={(checked) => void changeCloseBehavior(checked)}
                  />
                  <Switch
                    label="Resumen diario"
                    description="Desde las 08:00, la isla muestra una vez al día cómo va tu jornada. Si no hay datos, no inventa métricas."
                    checked={digestEnabled}
                    onChange={(checked) => void toggleDigest(checked)}
                  />
                  <Switch
                    label="Recordatorios de tareas"
                    description="Las tareas con hora avisan en la isla; si la isla está apagada, como notificación de Windows. Puedes completarlas o posponerlas desde el aviso."
                    checked={remindersEnabled}
                    onChange={(checked) => void toggleReminders(checked)}
                  />
                </Section>

                <Section
                  title="Atajos"
                  description="Acceso rápido sin salir de lo que estés haciendo."
                >
                  <div className="path-row">
                    <div className="grow">
                      <div className="path-label">Nueva tarea rápida</div>
                      <div className="shortcut-keys">
                        {(shortcut?.accelerator ?? "Ctrl+Shift+Space")
                          .split("+")
                          .map((key) => (
                            <kbd className="shortcut-key" key={key}>
                              {key}
                            </kbd>
                          ))}
                      </div>
                    </div>
                    <Badge tone={shortcut?.available ? "success" : "warning"}>
                      {shortcut ? (shortcut.available ? "Activo" : "No disponible") : "—"}
                    </Badge>
                  </div>
                  {shortcut && !shortcut.available ? (
                    <p className="shortcut-warning">
                      <Icon name="alert" size={13} />
                      Otra aplicación ya usa esta combinación. Drako sigue funcionando; el atajo
                      global queda inactivo hasta que se libere.
                    </p>
                  ) : null}
                </Section>

                <Section title="Apariencia" description="Densidad de la interfaz.">
                  <div className="density-picker">
                    {[
                      { value: "comfortable", label: "Cómoda", hint: "Más aire entre elementos" },
                      { value: "compact", label: "Compacta", hint: "Más contenido en pantalla" },
                    ].map((option) => (
                      <button
                        key={option.value}
                        type="button"
                        className="density-option"
                        data-active={density === option.value}
                        onClick={() => void changeDensity(option.value)}
                      >
                        <span className="density-preview" data-density={option.value}>
                          <span />
                          <span />
                          <span />
                        </span>
                        <span className="density-copy">
                          <span className="density-label">{option.label}</span>
                          <span className="density-hint">{option.hint}</span>
                        </span>
                        {density === option.value ? <Icon name="check" size={14} /> : null}
                      </button>
                    ))}
                  </div>
                </Section>

                <Section title="Privacidad" description="Nada sale de tu equipo sin que lo sepas.">
                  <div className="info-row">
                    <Icon name="lock" size={16} className="dim" />
                    <div>
                      <div className="info-row-title">Sin telemetría</div>
                      <p className="info-row-text">
                        La aplicación no envía estadísticas. Las únicas conexiones externas son las
                        que tú configures (por ahora, el proveedor de IA).
                      </p>
                    </div>
                  </div>
                </Section>
              </div>
            ) : null}

            {tab === "ai" ? (
              <div className="settings-stack">
                <Section
                  title="Proveedor de IA"
                  description="Toda la inteligencia se ejecuta en la nube. El chat no responde sin proveedor."
                  action={
                    <Badge tone={hasKey && provider !== "none" ? "success" : "warning"} icon={hasKey ? "check" : "alert"}>
                      {hasKey && provider !== "none" ? "Conectado" : "Sin configurar"}
                    </Badge>
                  }
                >
                  <div className="form-grid">
                    <Field label="Proveedor" htmlFor="ai-provider">
                      <select
                        id="ai-provider"
                        className="input select"
                        value={provider}
                        onChange={(event) => changeProvider(event.target.value)}
                      >
                        {PROVIDERS.map((item) => (
                          <option key={item.value} value={item.value}>
                            {item.label}
                          </option>
                        ))}
                      </select>
                    </Field>

                    <Field label="Modelo" htmlFor="ai-model" hint="Ej. gpt-4o-mini, gpt-4.1-mini">
                      <TextInput
                        id="ai-model"
                        value={model}
                        placeholder={providerMeta?.model || "gpt-4o-mini"}
                        onChange={(event) => setModel(event.target.value)}
                        disabled={provider === "none"}
                      />
                    </Field>

                    <Field
                      label="URL base"
                      htmlFor="ai-base"
                      hint="Debe aceptar POST /chat/completions compatible con OpenAI."
                    >
                      <TextInput
                        id="ai-base"
                        value={baseUrl}
                        placeholder="https://api.openai.com/v1"
                        onChange={(event) => setBaseUrl(event.target.value)}
                        disabled={provider === "none"}
                      />
                    </Field>
                  </div>

                  <div className="form-actions">
                    <Button variant="primary" onClick={() => void saveAiConfig()} loading={savingConfig}>
                      Guardar configuración
                    </Button>
                  </div>
                </Section>

                <Section
                  title="Clave de API"
                  description="Se guarda en el Administrador de credenciales de Windows. Nunca se escribe en el código, ni en la base de datos, ni en los registros."
                >
                  <div className="key-row">
                    <div className="key-status">
                      <span className={`key-dot ${hasKey ? "is-set" : ""}`} />
                      <span>
                        {hasKey
                          ? "Hay una clave guardada para este proveedor."
                          : "No hay ninguna clave guardada."}
                      </span>
                    </div>
                    {hasKey ? (
                      <Button variant="ghost" size="sm" icon="trash" onClick={() => void clearKey()}>
                        Eliminar
                      </Button>
                    ) : null}
                  </div>

                  <div className="key-form">
                    <TextInput
                      type="password"
                      value={apiKey}
                      placeholder="sk-…"
                      autoComplete="off"
                      onChange={(event) => setApiKey(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === "Enter") void saveKey();
                      }}
                      disabled={!isDesktop || provider === "none"}
                      aria-label="Clave de API"
                    />
                    <Button
                      variant="secondary"
                      onClick={() => void saveKey()}
                      loading={savingKey}
                      disabled={!apiKey.trim() || !isDesktop || provider === "none"}
                    >
                      Guardar clave
                    </Button>
                  </div>

                  {provider === "none" ? (
                    <p className="section-note tight">
                      Elige un proveedor arriba y guarda la configuración antes de añadir la clave.
                    </p>
                  ) : !isDesktop ? (
                    <p className="section-note tight">
                      La gestión de claves requiere la aplicación de escritorio.
                    </p>
                  ) : (
                    <p className="section-note tight">
                      Al guardar, la clave viaja directamente al almacén seguro del sistema. No pasa
                      por el frontend ni queda en memoria después de cerrar el diálogo.
                    </p>
                  )}
                </Section>

                <Section
                  title="Probar conexión"
                  description="Comprueba que el proveedor responde de verdad y encuentra un modelo que no esté saturado."
                  action={
                    <Badge
                      tone={
                        testing
                          ? "info"
                          : connection
                            ? connection.ok
                              ? "success"
                              : "danger"
                            : "neutral"
                      }
                      icon={testing ? "sparkles" : connection ? (connection.ok ? "check" : "alert") : "sparkles"}
                    >
                      {testing
                        ? "Comprobando…"
                        : connection
                          ? connection.ok
                            ? `${(connection.latencyMs / 1000).toFixed(1)} s`
                            : "Sin respuesta"
                          : "Sin probar"}
                    </Badge>
                  }
                >
                  <div className="form-actions">
                    <Button
                      variant="secondary"
                      icon="play"
                      loading={testing && testingModel === null}
                      disabled={!isDesktop || !hasKey || provider === "none" || testing}
                      onClick={() => void testConnection()}
                    >
                      Probar conexión
                    </Button>
                  </div>

                  <p className="section-note tight">
                    Se prueba la configuración guardada con una petición mínima. No gasta
                    dictados ni cambia nada. Si el proveedor está saturado, aquí lo verás con su
                    error exacto.
                  </p>

                  {connection ? (
                    <div
                      className={`connection-result ${connection.ok ? "is-ok" : "is-error"}`}
                      role={connection.ok ? "status" : "alert"}
                    >
                      <Icon name={connection.ok ? "check" : "alert"} size={15} />
                      <div>
                        <strong>
                          {connection.ok
                            ? `${connection.model} respondió en ${(connection.latencyMs / 1000).toFixed(1)} s`
                            : `${connection.model} no respondió`}
                        </strong>
                        {connection.ok ? (
                          connection.detail ? (
                            <p className="selectable">«{connection.detail}»</p>
                          ) : null
                        ) : (
                          <p className="selectable">{connection.error}</p>
                        )}
                      </div>
                    </div>
                  ) : null}

                  {modelsError ? (
                    <p className="section-note tight">
                      No se pudo listar los modelos: {modelsError}
                    </p>
                  ) : null}

                  {models.length > 0 ? (
                    <>
                      <div className="model-list-head">
                        <span>Modelos disponibles · {models.length}</span>
                        <TextInput
                          value={modelFilter}
                          placeholder="Filtrar modelos"
                          aria-label="Filtrar modelos"
                          onChange={(event) => setModelFilter(event.target.value)}
                        />
                      </div>

                      <ul className="model-list">
                        {filteredModels.map((item) => {
                          const result = modelResults[item.id];
                          const inUse = item.id === config?.model;
                          return (
                            <li key={item.id} className="model-item" data-active={inUse}>
                              <span className="model-name mono selectable">{item.id}</span>
                              {inUse ? <Badge tone="accent">En uso</Badge> : null}
                              {result ? (
                                <Badge tone={result.ok ? "success" : "danger"}>
                                  {result.ok
                                    ? `${(result.latencyMs / 1000).toFixed(1)} s`
                                    : "Falla"}
                                </Badge>
                              ) : null}
                              <Button
                                variant="ghost"
                                size="sm"
                                loading={testingModel === item.id}
                                disabled={testing}
                                onClick={() => void testConnection(item.id)}
                              >
                                Probar
                              </Button>
                              <Button
                                variant="ghost"
                                size="sm"
                                icon="check"
                                disabled={inUse || provider === "none" || savingConfig}
                                onClick={() => void useModel(item.id)}
                              >
                                Usar
                              </Button>
                            </li>
                          );
                        })}
                      </ul>

                      {filteredModels.length === 0 ? (
                        <p className="empty-inline">Ningún modelo coincide con el filtro.</p>
                      ) : null}
                    </>
                  ) : null}
                </Section>

                <Section title="Cómo usa Drako la IA" description="Transparencia sobre lo que se envía.">
                  <ul className="plain-list">
                    <li>Se envía el historial reciente de la conversación y tus notas de memoria.</li>
                    <li>No se envían archivos de tu equipo ni datos del sistema.</li>
                    <li>Sin clave configurada, el chat se queda en silencio: no hay respuestas simuladas.</li>
                  </ul>
                </Section>
              </div>
            ) : null}

            {tab === "voice" ? (
              <div className="settings-stack">
                <Section
                  title="Dictado por voz"
                  description="Habla en lugar de escribir. Tú decides cuándo se enciende el micrófono."
                  action={
                    <Badge
                      tone={micPermission ? "success" : "warning"}
                      icon={micPermission ? "check" : "lock"}
                    >
                      {micPermission ? "Permitido" : "Bloqueado"}
                    </Badge>
                  }
                >
                  <Switch
                    label="Permitir el uso del micrófono"
                    description="Sin este permiso, el botón del micrófono no abre el dispositivo. Drako nunca activa el micrófono al iniciar."
                    risk="medium"
                    checked={micPermission}
                    onChange={(checked) => void togglePermission("pc.microphone", checked)}
                  />

                  <ul className="plain-list">
                    <li>
                      Pulsas el micrófono, hablas y vuelves a pulsar para detener. La grabación se
                      corta sola a los 60 segundos.
                    </li>
                    <li>
                      Al detener, el audio se envía al proveedor de IA configurado para
                      transcribirlo. Es la única conexión externa del dictado.
                    </li>
                    <li>
                      El audio nunca se escribe en disco. Se borra de la memoria al transcribirlo,
                      al cancelar o al cerrar la aplicación.
                    </li>
                    <li>
                      La transcripción se inserta en el borrador: revísala antes de enviarla. Si el
                      proveedor falla, el borrador no se toca y puedes reintentar sin volver a
                      grabar.
                    </li>
                  </ul>

                  <p className="section-note tight">
                    Límite: 20 dictados por hora y 100 al día. El micrófono y la lectura en voz alta
                    son independientes: si uno falla, el otro sigue funcionando.
                  </p>
                </Section>

                <Section
                  title="Lectura en voz alta"
                  description="Drako puede leer sus respuestas con la voz integrada de Windows. Solo cuando se lo pidas."
                >
                  <Switch
                    label="Mostrar «Escuchar» en las respuestas"
                    description="Apagado por defecto. Cada respuesta muestra un botón «Escuchar» y puedes detener la lectura en cualquier momento."
                    checked={ttsEnabled}
                    onChange={(checked) => void toggleTts(checked)}
                  />

                  <Field
                    label="Voz"
                    htmlFor="tts-voice"
                    hint={
                      voices.length === 0
                        ? "No se encontraron voces instaladas en Windows."
                        : "Se usa SAPI, el motor de voz integrado de Windows. No hay ventanas visibles."
                    }
                  >
                    <select
                      id="tts-voice"
                      className="input select"
                      value={ttsVoice}
                      disabled={!ttsEnabled || voices.length === 0}
                      onChange={(event) => void changeTtsVoice(event.target.value)}
                    >
                      <option value="">Voz predeterminada del sistema</option>
                      {voices.map((voice) => (
                        <option key={voice.name} value={voice.name}>
                          {voice.name}
                          {voice.culture ? ` · ${voice.culture}` : ""}
                        </option>
                      ))}
                    </select>
                  </Field>

                  <div className="form-actions">
                    <Button
                      variant="secondary"
                      size="sm"
                      icon={voiceSpeaking ? "stop" : "play"}
                      onClick={() => void testVoice()}
                      disabled={!ttsEnabled}
                    >
                      {voiceSpeaking ? "Detener prueba" : "Probar voz"}
                    </Button>
                  </div>

                  <p className="section-note tight">
                    La reproducción usa un proceso oculto de Windows: nunca aparece una ventana. Un
                    fallo de voz no afecta al chat ni al dictado.
                  </p>
                </Section>
              </div>
            ) : null}

            {tab === "memory" ? (
              <div className="settings-stack">
                <Section
                  title="Extracción automática"
                  description="Drako puede detectar recuerdos útiles en el chat. Siempre son propuestas: nada se guarda sin tu confirmación."
                >
                  <Switch
                    label="Drako puede proponer recuerdos"
                    description="Se ejecuta después de tus mensajes, con límites de uso y sin bloquear la conversación. Si falla, el chat sigue igual."
                    checked={memoryExtractionEnabled}
                    onChange={(checked) => void toggleMemoryExtraction(checked)}
                  />
                  <p className="section-note tight">
                    Las propuestas aparecen en el chat y aquí abajo, en «Pendientes de revisar».
                    También puedes descartarlas sin guardar nada.
                  </p>
                </Section>

                <Section
                  title="Memoria local"
                  description="Recuerdos que Drako usará en próximas conversaciones. Se guardan en tu equipo y puedes editarlos o borrarlos."
                  action={
                    <Badge tone={pendingMemories.length > 0 ? "warning" : "neutral"}>
                      {memories.length} recuerdo(s)
                    </Badge>
                  }
                >
                  <div className="memory-form">
                    <TextArea
                      rows={3}
                      value={newMemory}
                      placeholder="Ej. Prefiero respuestas cortas y directas. Trabajo por las mañanas."
                      onChange={(event) => setNewMemory(event.target.value)}
                    />
                    <div className="memory-form-row">
                      <select
                        className="input select memory-kind-select"
                        value={memoryKind}
                        onChange={(event) => {
                          const value = event.target.value as MemoryKind;
                          setMemoryKind(value);
                          if (value !== "temporary") setMemoryExpiry("");
                        }}
                        aria-label="Tipo de recuerdo"
                      >
                        {MEMORY_KINDS.map((kind) => (
                          <option key={kind.value} value={kind.value}>
                            {kind.label}
                          </option>
                        ))}
                      </select>
                      {memoryKind === "temporary" ? (
                        <input
                          type="date"
                          className="input input-date"
                          value={memoryExpiry}
                          min={todayKey()}
                          onChange={(event) => setMemoryExpiry(event.target.value)}
                          aria-label="Fecha de caducidad"
                        />
                      ) : null}
                      <Button
                        variant="primary"
                        icon="plus"
                        onClick={() => void addMemory()}
                        disabled={!newMemory.trim()}
                      >
                        Añadir a la memoria
                      </Button>
                    </div>
                    <p className="section-note tight">
                      {MEMORY_KINDS.find((kind) => kind.value === memoryKind)?.hint}. Los temporales
                      caducan en la fecha que indiques.
                    </p>
                  </div>

                  {pendingMemories.length > 0 ? (
                    <div className="memory-group">
                      <div className="memory-group-head">
                        <span>Pendientes de revisar</span>
                        <Badge tone="warning">{pendingMemories.length}</Badge>
                      </div>
                      <ul className="memory-list">
                        {pendingMemories.map((memory) => (
                          <li key={memory.id} className="memory-item is-pending">
                            <Icon name="brain" size={14} className="dim" />
                            <div className="grow">
                              <div className="memory-item-head">
                                <span className="memory-kind">
                                  {MEMORY_KIND_LABEL[memory.kind] ?? "Recuerdo"}
                                </span>
                                {memory.expiresAt ? (
                                  <span className="memory-meta">
                                    Caduca el {formatFullDate(memory.expiresAt)}
                                  </span>
                                ) : null}
                              </div>
                              <p className="memory-content selectable">{memory.content}</p>
                              <span className="memory-meta">
                                {memory.source === "ai" ? "Propuesto por Drako" : "Añadido por ti"} ·{" "}
                                {formatDateTime(memory.createdAt)}
                              </span>
                            </div>
                            <div className="memory-actions">
                              <Button
                                variant="secondary"
                                size="sm"
                                icon="check"
                                onClick={() => void confirmMemory(memory)}
                              >
                                Guardar
                              </Button>
                              <Button
                                variant="ghost"
                                size="sm"
                                onClick={() => void discardMemory(memory)}
                              >
                                Descartar
                              </Button>
                            </div>
                          </li>
                        ))}
                      </ul>
                    </div>
                  ) : null}

                  <div className="memory-group">
                    <div className="memory-group-head">
                      <span>Guardados</span>
                      <Badge tone="neutral">{confirmedMemories.length}</Badge>
                    </div>

                    {confirmedMemories.length === 0 ? (
                      <p className="empty-inline">Todavía no hay recuerdos guardados.</p>
                    ) : (
                      <ul className="memory-list">
                        {confirmedMemories.map((memory) => (
                          <li
                            key={memory.id}
                            className="memory-item"
                            data-expired={memory.expired}
                          >
                            <Icon name="brain" size={14} className="dim" />
                            <div className="grow">
                              {editingMemory === memory.id ? (
                                <div className="memory-edit">
                                  <TextArea
                                    rows={3}
                                    value={editMemoryContent}
                                    onChange={(event) => setEditMemoryContent(event.target.value)}
                                    aria-label="Editar recuerdo"
                                  />
                                  <div className="memory-edit-row">
                                    <select
                                      className="input select memory-kind-select"
                                      value={editMemoryKind}
                                      onChange={(event) => {
                                        const value = event.target.value as MemoryKind;
                                        setEditMemoryKind(value);
                                        if (value !== "temporary") setEditMemoryExpiry("");
                                      }}
                                      aria-label="Tipo de recuerdo"
                                    >
                                      {MEMORY_KINDS.map((kind) => (
                                        <option key={kind.value} value={kind.value}>
                                          {kind.label}
                                        </option>
                                      ))}
                                    </select>
                                    {editMemoryKind === "temporary" ? (
                                      <input
                                        type="date"
                                        className="input input-date"
                                        value={editMemoryExpiry}
                                        min={todayKey()}
                                        onChange={(event) => setEditMemoryExpiry(event.target.value)}
                                        aria-label="Fecha de caducidad"
                                      />
                                    ) : null}
                                  </div>
                                  <div className="form-actions">
                                    <Button
                                      variant="primary"
                                      size="sm"
                                      icon="check"
                                      onClick={() => void saveMemory(memory)}
                                    >
                                      Guardar cambios
                                    </Button>
                                    <Button
                                      variant="ghost"
                                      size="sm"
                                      onClick={() => setEditingMemory(null)}
                                    >
                                      Cancelar
                                    </Button>
                                  </div>
                                </div>
                              ) : (
                                <>
                                  <div className="memory-item-head">
                                    <span className="memory-kind">
                                      {MEMORY_KIND_LABEL[memory.kind] ?? "Recuerdo"}
                                    </span>
                                    {memory.source === "ai" ? (
                                      <Badge tone="info">Drako</Badge>
                                    ) : null}
                                    {memory.expired ? (
                                      <Badge tone="danger">Caducado</Badge>
                                    ) : null}
                                    {memory.expiresAt ? (
                                      <span className="memory-meta">
                                        Caduca el {formatFullDate(memory.expiresAt)}
                                      </span>
                                    ) : null}
                                  </div>
                                  <p className="memory-content selectable">{memory.content}</p>
                                  <span className="memory-meta">
                                    {formatDateTime(memory.createdAt)}
                                  </span>
                                </>
                              )}
                            </div>
                            {editingMemory !== memory.id ? (
                              <div className="memory-actions">
                                <IconButton
                                  icon="edit"
                                  label="Editar recuerdo"
                                  size={14}
                                  onClick={() => beginEditMemory(memory)}
                                />
                                <IconButton
                                  icon="trash"
                                  label="Borrar recuerdo"
                                  size={14}
                                  onClick={() => void removeMemory(memory)}
                                />
                              </div>
                            ) : null}
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>

                  {expiredMemories.length > 0 ? (
                    <div className="memory-cleanup">
                      <div className="grow">
                        <strong>{expiredMemories.length} recuerdo(s) caducado(s)</strong>
                        <p>
                          Ya no se usan en el chat. Puedes borrarlos para que la memoria no crezca
                          sin límite.
                        </p>
                      </div>
                      <Button
                        variant="ghost"
                        size="sm"
                        icon="trash"
                        loading={cleaningMemories}
                        onClick={() => void cleanupExpiredMemories()}
                      >
                        Borrar caducadas
                      </Button>
                    </div>
                  ) : null}
                </Section>

                <p className="section-note">
                  La extracción automática tiene límites: 40 intentos por hora, 150 al día y 15
                  segundos por conversación. Si se alcanza el límite, Drako deja de proponer sin
                  interrumpir el chat.
                </p>
              </div>
            ) : null}

            {tab === "permissions" ? (
              <div className="settings-stack">
                <Section
                  title="Permisos granulares"
                  description="Nada se ejecuta sin estar activado aquí. Los cambios se aplican al instante."
                >
                  <div className="stack">
                    {PERMISSION_DEFINITIONS.map((definition) => (
                      <Switch
                        key={definition.key}
                        label={definition.label}
                        description={definition.description}
                        risk={definition.risk}
                        checked={Boolean(permissions[definition.key])}
                        onChange={(checked) => void togglePermission(definition.key, checked)}
                      />
                    ))}
                  </div>
                </Section>

                <Section title="Cómo se protege una acción delicada" description="Reglas fijas de la aplicación.">
                  <ul className="plain-list">
                    <li>Las acciones sensibles piden confirmación con la ruta o el contenido visibles.</li>
                    <li>Puedes revocar un permiso en cualquier momento; surte efecto de inmediato.</li>
                    <li>El inicio de aplicaciones solo acepta accesos directos del menú Inicio.</li>
                    <li>
                      Las carpetas exploradas, las rutas abiertas y las aplicaciones iniciadas
                      quedan en el registro local (Ajustes → Datos), que puedes borrar cuando
                      quieras.
                    </li>
                  </ul>
                </Section>
              </div>
            ) : null}

            {tab === "data" ? (
              <div className="settings-stack">
                <Section
                  title="Almacenamiento local"
                  description="Drako Desk funciona sin cuenta y sin nube."
                  action={
                    <Button variant="ghost" size="sm" icon="external" onClick={() => void openDataFolder()}>
                      Abrir carpeta
                    </Button>
                  }
                >
                  <div className="stack">
                    <div className="path-row">
                      <div className="grow">
                        <div className="path-label">Base de datos SQLite</div>
                        <div className="path-value mono selectable">{info?.dbPath ?? "—"}</div>
                      </div>
                      <IconButton
                        icon="copy"
                        label="Copiar ruta"
                        size={14}
                        onClick={() => void copy(info?.dbPath ?? "")}
                      />
                    </div>
                    <div className="path-row">
                      <div className="grow">
                        <div className="path-label">Carpeta de datos</div>
                        <div className="path-value mono selectable">{info?.dataDir ?? "—"}</div>
                      </div>
                    </div>
                  </div>
                </Section>

                <Section
                  title="Copia de seguridad"
                  description="Una copia consistente de la base de datos, guardada en tu equipo. Se conservan las últimas 10. Restaurar sustituye la base actual y guarda antes una copia del estado que se reemplaza."
                  action={
                    <>
                      <Button
                        variant="ghost"
                        size="sm"
                        icon="external"
                        onClick={() => void openBackups()}
                      >
                        Abrir carpeta
                      </Button>
                      <Button
                        variant="primary"
                        size="sm"
                        icon="save"
                        loading={creatingBackup}
                        onClick={() => void createBackup()}
                      >
                        Crear copia
                      </Button>
                    </>
                  }
                >
                  {backupsError ? (
                    <p className="audit-empty">
                      No se pudo leer la carpeta de copias. Vuelve a abrir esta pestaña; si sigue
                      igual, revisa que la app tenga acceso a su carpeta de datos.
                    </p>
                  ) : backups.length === 0 ? (
                    <p className="audit-empty">
                      Todavía no hay copias. La primera se crea al pulsar «Crear copia» y no toca
                      la base de datos actual.
                    </p>
                  ) : (
                    <ul className="audit-list">
                      {backups.map((entry) => (
                        <li className="audit-row" key={entry.path}>
                          <span className="audit-icon">
                            <Icon name="save" size={14} />
                          </span>
                          <div className="audit-copy">
                            <span className="audit-target" title={entry.path}>
                              {entry.fileName}
                            </span>
                            <span className="audit-meta">
                              {formatBytes(entry.sizeBytes)} · {relativeTime(entry.createdAt)}
                            </span>
                          </div>
                          <IconButton
                            icon="restore"
                            label={`Restaurar ${entry.fileName}`}
                            size={14}
                            disabled={
                              restoringBackup === entry.path || deletingBackup === entry.path
                            }
                            onClick={() => void restoreBackup(entry)}
                          />
                          <IconButton
                            icon="trash"
                            label={`Borrar ${entry.fileName}`}
                            size={14}
                            disabled={
                              deletingBackup === entry.path || restoringBackup === entry.path
                            }
                            onClick={() => void deleteBackup(entry)}
                          />
                        </li>
                      ))}
                    </ul>
                  )}
                </Section>

                <Section
                  title="Registro de acciones"
                  description="Qué hizo Drako sobre Windows: carpetas exploradas, rutas abiertas y aplicaciones iniciadas. Se guardan las últimas 500."
                  action={
                    <Button
                      variant="ghost"
                      size="sm"
                      icon="trash"
                      disabled={actionLog.length === 0 || clearingLog}
                      loading={clearingLog}
                      onClick={() => void clearActionLog()}
                    >
                      Borrar registro
                    </Button>
                  }
                >
                  {actionLogError ? (
                    <p className="audit-empty">
                      No se pudo leer el registro local. Vuelve a abrir esta pestaña; si sigue
                      igual, revisa que la app tenga acceso a su carpeta de datos.
                    </p>
                  ) : actionLog.length === 0 ? (
                    <p className="audit-empty">
                      Todavía no hay acciones registradas. Se anotarán aquí cuando explores una
                      carpeta, abras una ruta o inicies una aplicación.
                    </p>
                  ) : (
                    <ul className="audit-list">
                      {actionLog.map((entry) => {
                        const kind = ACTION_KIND[entry.kind];
                        const result = ACTION_RESULT[entry.result];
                        return (
                          <li className="audit-row" key={entry.id}>
                            <span className="audit-icon">
                              <Icon name={kind.icon} size={14} />
                            </span>
                            <div className="audit-copy">
                              <span className="audit-target" title={entry.target}>
                                {entry.target}
                              </span>
                              <span className="audit-meta">
                                {kind.label} · {relativeTime(entry.createdAt)}
                              </span>
                              {entry.detail ? (
                                <span className="audit-detail">{entry.detail}</span>
                              ) : null}
                            </div>
                            <Badge tone={result.tone}>{result.label}</Badge>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </Section>

                <Section title="Acerca de" description="Versión instalada.">
                  <div className="about-grid">
                    <div className="about-row">
                      <span className="dim">Aplicación</span>
                      <span>Drako Desk</span>
                    </div>
                    <div className="about-row">
                      <span className="dim">Versión</span>
                      <span className="mono">v{info?.appVersion ?? "0.1.0"}</span>
                    </div>
                    <div className="about-row">
                      <span className="dim">Entorno</span>
                      <span>{isDesktop ? "Tauri 2 · WebView2" : "Navegador (vista previa)"}</span>
                    </div>
                    <div className="about-row">
                      <span className="dim">Modelo de IA</span>
                      <span>{provider === "none" ? "No configurado" : `${provider} · ${model || "sin modelo"}`}</span>
                    </div>
                  </div>
                </Section>
              </div>
            ) : null}
          </div>
        </div>
      </div>
    </div>
  );
}
