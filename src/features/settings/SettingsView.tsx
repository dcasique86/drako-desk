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
  getAutostart,
  isDesktop,
  memoryApi,
  pcApi,
  permissionsApi,
  setAutostart,
  settingsApi,
} from "@/lib/bridge";
import { PERMISSION_DEFINITIONS } from "@/lib/permissions";
import { formatDateTime } from "@/lib/time";
import type { AiConfig, Memory, PermissionKey, SystemInfo } from "@/lib/types";

type Tab = "general" | "ai" | "memory" | "permissions" | "data";

const TABS: { id: Tab; label: string; icon: "settings" | "sparkles" | "brain" | "shield" | "memory" }[] = [
  { id: "general", label: "General", icon: "settings" },
  { id: "ai", label: "Inteligencia artificial", icon: "sparkles" },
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

export function SettingsView() {
  const [tab, setTab] = useState<Tab>("general");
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
  const [permissions, setPermissions] = useState<Record<string, boolean>>({});
  const [info, setInfo] = useState<SystemInfo | null>(null);
  const [loading, setLoading] = useState(true);

  const confirm = useConfirm();
  const toast = useToast();

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const [all, aiConfig, perms, memoryList, systemInfo] = await Promise.all([
          settingsApi.all(),
          settingsApi.aiConfig(),
          permissionsApi.list(),
          memoryApi.list(),
          pcApi.systemInfo().catch(() => null),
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

        if (isDesktop) {
          try {
            setAutostartState(await getAutostart());
          } catch {
            setAutostartSupported(false);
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

  const density = settings[DENSITY_KEY] ?? "comfortable";

  useEffect(() => {
    document.documentElement.dataset.density = density;
  }, [density]);

  const hasKey = config?.hasKey ?? false;

  const providerMeta = useMemo(
    () => PROVIDERS.find((item) => item.value === provider),
    [provider],
  );

  const changeDensity = async (value: string) => {
    setSettings((current) => ({ ...current, [DENSITY_KEY]: value }));
    await settingsApi.set(DENSITY_KEY, value);
  };

  const islandEnabled = (settings[ISLAND_KEY] ?? "1") !== "0";
  const exitOnClose = (settings[CLOSE_BEHAVIOR_KEY] ?? "keep-island") === "exit";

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
    toast.push("Clave eliminada", "success");
  };

  const addMemory = async () => {
    const value = newMemory.trim();
    if (!value) return;
    try {
      const created = await memoryApi.add(value);
      setMemories((current) => [created, ...current]);
      setNewMemory("");
      toast.push("Nota guardada en la memoria local", "success");
    } catch {
      toast.push("No se pudo guardar la nota", "danger");
    }
  };

  const removeMemory = async (memory: Memory) => {
    await memoryApi.remove(memory.id);
    setMemories((current) => current.filter((item) => item.id !== memory.id));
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

                <Section title="Cómo usa Drako la IA" description="Transparencia sobre lo que se envía.">
                  <ul className="plain-list">
                    <li>Se envía el historial reciente de la conversación y tus notas de memoria.</li>
                    <li>No se envían archivos de tu equipo ni datos del sistema.</li>
                    <li>Sin clave configurada, el chat se queda en silencio: no hay respuestas simuladas.</li>
                  </ul>
                </Section>
              </div>
            ) : null}

            {tab === "memory" ? (
              <div className="settings-stack">
                <Section
                  title="Memoria local"
                  description="Notas que Drako recordará en las próximas conversaciones. Se guardan en tu equipo y puedes borrarlas."
                  action={<Badge tone="neutral">{memories.length} nota(s)</Badge>}
                >
                  <div className="memory-form">
                    <TextArea
                      rows={3}
                      value={newMemory}
                      placeholder="Ej. Prefiero respuestas cortas y directas. Trabajo por las mañanas."
                      onChange={(event) => setNewMemory(event.target.value)}
                    />
                    <div className="form-actions">
                      <Button variant="primary" icon="plus" onClick={() => void addMemory()} disabled={!newMemory.trim()}>
                        Añadir a la memoria
                      </Button>
                    </div>
                  </div>

                  {memories.length === 0 ? (
                    <p className="empty-inline">La memoria está vacía.</p>
                  ) : (
                    <ul className="memory-list">
                      {memories.map((memory) => (
                        <li key={memory.id} className="memory-item">
                          <Icon name="brain" size={14} className="dim" />
                          <div className="grow">
                            <p className="memory-content selectable">{memory.content}</p>
                            <span className="memory-meta">{formatDateTime(memory.createdAt)}</span>
                          </div>
                          <IconButton
                            icon="trash"
                            label="Borrar nota"
                            size={14}
                            onClick={() => void removeMemory(memory)}
                          />
                        </li>
                      ))}
                    </ul>
                  )}
                </Section>

                <p className="section-note">
                  En esta versión la memoria se escribe manualmente. La extracción automática de
                  recuerdos a partir del chat llegará en una fase posterior.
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
                    <li>El inicio de aplicaciones todavía no está implementado: el permiso existe, la acción no.</li>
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
