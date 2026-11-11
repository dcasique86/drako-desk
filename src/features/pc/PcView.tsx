import { useCallback, useEffect, useMemo, useState } from "react";
import { Icon } from "@/components/Icon";
import { useConfirm, useToast } from "@/components/Overlays";
import { Button, EmptyState, IconButton, PageSpinner, Switch, TextInput } from "@/components/ui";
import { AppError, isDesktop, pcApi, permissionsApi } from "@/lib/bridge";
import { PERMISSION_DEFINITIONS } from "@/lib/permissions";
import { formatBytes, formatDuration } from "@/lib/time";
import type {
  DirListing,
  DirectoryRoot,
  LaunchApp,
  PermissionKey,
  SystemInfo,
} from "@/lib/types";
import type { ViewId } from "@/app/navigation";

export function PcView({ onNavigate }: { onNavigate: (view: ViewId) => void }) {
  const [info, setInfo] = useState<SystemInfo | null>(null);
  const [permissions, setPermissions] = useState<Record<string, boolean>>({});
  const [roots, setRoots] = useState<DirectoryRoot[]>([]);
  const [listing, setListing] = useState<DirListing | null>(null);
  const [loading, setLoading] = useState(true);
  const [browsing, setBrowsing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [apps, setApps] = useState<LaunchApp[]>([]);
  const [appsLoaded, setAppsLoaded] = useState(false);
  const [appsLoading, setAppsLoading] = useState(false);
  const [appsError, setAppsError] = useState<string | null>(null);
  const [appFilter, setAppFilter] = useState("");
  const [launching, setLaunching] = useState<string | null>(null);

  const confirm = useConfirm();
  const toast = useToast();

  const canRead = Boolean(permissions["pc.read_files"]);
  const canOpen = Boolean(permissions["pc.open_paths"]);
  const canLaunch = Boolean(permissions["pc.launch_apps"]);

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const [systemInfo, perms, rootList] = await Promise.all([
          pcApi.systemInfo(),
          permissionsApi.list(),
          pcApi.roots().catch(() => [] as DirectoryRoot[]),
        ]);
        if (!alive) return;
        setInfo(systemInfo);
        setPermissions(perms);
        setRoots(rootList);
      } catch (err) {
        toast.push(err instanceof AppError ? err.message : "No se pudo leer el sistema", "danger");
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const browse = useCallback(
    async (path?: string) => {
      setBrowsing(true);
      setError(null);
      try {
        const result = await pcApi.listDir(path);
        setListing(result);
      } catch (err) {
        const appError = err instanceof AppError ? err : null;
        setError(appError?.message ?? "No se pudo abrir esa carpeta");
      } finally {
        setBrowsing(false);
      }
    },
    [],
  );

  useEffect(() => {
    // Solo intenta cargar automáticamente una vez. Sin `!error`, un fallo
    // volvería a disparar la petición en bucle y ocultaría el mensaje real.
    if (canRead && !listing && !browsing && !error) void browse();
  }, [canRead, listing, browsing, error, browse]);

  const loadApps = useCallback(async () => {
    setAppsLoading(true);
    setAppsError(null);
    try {
      setApps(await pcApi.apps());
    } catch (err) {
      setAppsError(
        err instanceof AppError ? err.message : "No se pudieron listar las aplicaciones",
      );
    } finally {
      setAppsLoaded(true);
      setAppsLoading(false);
    }
  }, []);

  useEffect(() => {
    if (canLaunch && !appsLoaded && !appsLoading) void loadApps();
  }, [canLaunch, appsLoaded, appsLoading, loadApps]);

  const filteredApps = useMemo(() => {
    const term = appFilter.trim().toLowerCase();
    if (!term) return apps;
    return apps.filter((app) => app.name.toLowerCase().includes(term));
  }, [apps, appFilter]);

  const launchApp = async (target: LaunchApp) => {
    const ok = await confirm({
      title: "Iniciar aplicación",
      description: (
        <>
          Se iniciará <strong>{target.name}</strong> desde este acceso directo:
          <br />
          <span className="mono selectable">{target.path}</span>
        </>
      ),
      confirmLabel: "Iniciar",
    });
    if (!ok) return;

    setLaunching(target.path);
    try {
      await pcApi.launchApp(target.path);
      toast.push(`${target.name} iniciada`, "success");
    } catch (err) {
      toast.push(
        err instanceof AppError ? err.message : "No se pudo iniciar la aplicación",
        "danger",
      );
    } finally {
      setLaunching(null);
    }
  };

  const togglePermission = async (key: PermissionKey, granted: boolean) => {
    const definition = PERMISSION_DEFINITIONS.find((item) => item.key === key);
    if (granted && definition?.requiresConfirmation) {
      const ok = await confirm({
        title: `Activar «${definition.label}»`,
        description:
          "Drako podrá usar esta capacidad en tu equipo. Los detalles quedan registrados y puedes revocarla aquí cuando quieras.",
        confirmLabel: "Activar permiso",
      });
      if (!ok) return;
    }
    try {
      await permissionsApi.set(key, granted);
      setPermissions((current) => ({ ...current, [key]: granted }));
      if (key === "pc.read_files" && granted) void browse();
      toast.push(granted ? "Permiso activado" : "Permiso revocado", granted ? "success" : "neutral");
    } catch {
      toast.push("No se pudo cambiar el permiso", "danger");
    }
  };

  const openPath = async (path: string, isDirectory: boolean) => {
    if (!canOpen) {
      toast.push("Activa el permiso «Abrir carpetas y archivos» primero", "warning");
      return;
    }
    const ok = await confirm({
      title: isDirectory ? "Abrir carpeta" : "Abrir archivo",
      description: (
        <>
          Se abrirá en Windows: <span className="mono selectable">{path}</span>
        </>
      ),
      confirmLabel: "Abrir",
    });
    if (!ok) return;
    try {
      await pcApi.openPath(path);
    } catch (err) {
      toast.push(err instanceof AppError ? err.message : "No se pudo abrir la ruta", "danger");
    }
  };

  const copy = async (value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      toast.push("Copiado al portapapeles", "success");
    } catch {
      toast.push("No se pudo copiar", "danger");
    }
  };

  const parent = listing?.parent ?? null;

  return (
    <div className="view">
      <header className="view-header">
        <div className="view-header-main">
          <span className="view-eyebrow">Sistema</span>
          <h1 className="view-title">Mi PC</h1>
          <p className="view-subtitle">
            {isDesktop
              ? "Información real del equipo y acceso a carpetas con tu permiso."
              : "Estás viendo datos del navegador, no de tu equipo."}
          </p>
        </div>
        <div className="view-actions">
          <Button variant="ghost" icon="settings" size="sm" onClick={() => onNavigate("settings")}>
            Gestionar permisos
          </Button>
        </div>
      </header>

      <div className="view-body">
        <div className="view-inner">
          {loading ? (
            <PageSpinner label="Consultando el sistema" />
          ) : (
            <>
              <div className="sys-grid">
                <div className="sys-card">
                  <span className="sys-icon">
                    <Icon name="pc" size={16} />
                  </span>
                  <span className="sys-label">Sistema</span>
                  <span className="sys-value">{info?.os ?? "—"}</span>
                  <span className="sys-foot">Versión {info?.osVersion ?? "—"}</span>
                </div>
                <div className="sys-card">
                  <span className="sys-icon">
                    <Icon name="cpu" size={16} />
                  </span>
                  <span className="sys-label">Procesador</span>
                  <span className="sys-value">{info?.cpuCount ?? 0} núcleos</span>
                  <span className="sys-foot truncate">{info?.hostname ?? "—"}</span>
                </div>
                <div className="sys-card">
                  <span className="sys-icon">
                    <Icon name="memory" size={16} />
                  </span>
                  <span className="sys-label">Memoria</span>
                  <span className="sys-value">{info ? `${info.freeMemoryGb.toFixed(1)} GB libres` : "—"}</span>
                  <span className="sys-foot">de {info ? info.totalMemoryGb.toFixed(1) : "—"} GB</span>
                </div>
                <div className="sys-card">
                  <span className="sys-icon">
                    <Icon name="clock" size={16} />
                  </span>
                  <span className="sys-label">Encendido</span>
                  <span className="sys-value">{formatDuration(info?.uptimeSeconds ?? 0)}</span>
                  <span className="sys-foot">Drako v{info?.appVersion ?? "—"}</span>
                </div>
              </div>

              <section className="card">
                <header className="card-header">
                  <div className="card-heading">
                    <h2 className="card-title">Archivos</h2>
                    <p className="card-description">
                      Solo carpetas personales. No se lee el contenido de los archivos: únicamente
                      nombres, tamaño y fecha.
                    </p>
                  </div>
                  <div className="card-action">
                    {listing ? (
                      <Button variant="ghost" icon="reset" size="sm" onClick={() => void browse()} loading={browsing}>
                        Inicio
                      </Button>
                    ) : null}
                  </div>
                </header>

                <div className="card-body">
                  {!canRead ? (
                    <div className="permission-gate">
                      <div className="permission-gate-icon">
                        <Icon name="lock" size={20} />
                      </div>
                      <div>
                        <h3 className="permission-gate-title">El explorador está bloqueado</h3>
                        <p className="permission-gate-text">
                          Necesitas activar «Explorar archivos y carpetas». Sin ese permiso, esta
                          sección no puede listar nada.
                        </p>
                      </div>
                      <Button
                        variant="primary"
                        onClick={() => void togglePermission("pc.read_files", true)}
                      >
                        Activar permiso
                      </Button>
                    </div>
                  ) : (
                    <>
                      <div className="root-chips">
                        {roots.map((root) => (
                          <button
                            key={root.path}
                            type="button"
                            className="root-chip"
                            onClick={() => void browse(root.path)}
                          >
                            <Icon name="folder" size={13} />
                            {root.label}
                          </button>
                        ))}
                      </div>

                      <div className="browser-bar">
                        <IconButton
                          icon="chevronLeft"
                          label="Carpeta superior"
                          size={15}
                          disabled={!parent}
                          onClick={() => parent && void browse(parent)}
                        />
                        <span className="browser-path mono selectable">{listing?.path ?? "—"}</span>
                        {listing ? (
                          <IconButton
                            icon="external"
                            label="Abrir en el Explorador"
                            size={14}
                            onClick={() => void openPath(listing.path, true)}
                          />
                        ) : null}
                      </div>

                      {error ? (
                        <div className="inline-alert is-inline">
                          <Icon name="alert" size={15} />
                          <div className="grow">{error}</div>
                        </div>
                      ) : browsing && !listing ? (
                        <PageSpinner label="Leyendo carpeta" />
                      ) : listing && listing.entries.length === 0 ? (
                        <p className="empty-inline">Esta carpeta está vacía.</p>
                      ) : (
                        <ul className="file-list">
                          {listing?.entries.map((entry) => (
                            <li key={entry.path} className="file-item">
                              <button
                                type="button"
                                className="file-main"
                                onClick={() =>
                                  entry.isDirectory
                                    ? void browse(entry.path)
                                    : void openPath(entry.path, false)
                                }
                              >
                                <span className="file-icon" data-dir={entry.isDirectory}>
                                  <Icon name={entry.isDirectory ? "folder" : "file"} size={15} />
                                </span>
                                <span className="file-name truncate">{entry.name}</span>
                                {entry.isDirectory ? null : (
                                  <span className="file-size">{formatBytes(entry.size)}</span>
                                )}
                                {entry.isDirectory ? <Icon name="chevronRight" size={13} className="dim" /> : null}
                              </button>
                            </li>
                          ))}
                        </ul>
                      )}
                    </>
                  )}
                </div>
              </section>

              <section className="card">
                <header className="card-header">
                  <div className="card-heading">
                    <h2 className="card-title">Aplicaciones</h2>
                    <p className="card-description">
                      Inicia aplicaciones desde sus accesos directos del menú Inicio. Cada inicio
                      pide confirmación con la ruta visible.
                    </p>
                  </div>
                  <div className="card-action">
                    {canLaunch ? (
                      <Button
                        variant="ghost"
                        icon="reset"
                        size="sm"
                        loading={appsLoading}
                        onClick={() => void loadApps()}
                      >
                        Actualizar
                      </Button>
                    ) : null}
                  </div>
                </header>

                <div className="card-body">
                  {!canLaunch ? (
                    <div className="permission-gate">
                      <div className="permission-gate-icon">
                        <Icon name="lock" size={20} />
                      </div>
                      <div>
                        <h3 className="permission-gate-title">Iniciar aplicaciones está bloqueado</h3>
                        <p className="permission-gate-text">
                          Necesitas activar «Iniciar aplicaciones». Solo se ofrecen accesos
                          directos del menú Inicio y cada uno se confirma antes de abrirse.
                        </p>
                      </div>
                      <Button
                        variant="primary"
                        onClick={() => void togglePermission("pc.launch_apps", true)}
                      >
                        Activar permiso
                      </Button>
                    </div>
                  ) : appsLoading && !appsLoaded ? (
                    <PageSpinner label="Buscando aplicaciones" />
                  ) : appsError ? (
                    <div className="inline-alert is-inline">
                      <Icon name="alert" size={15} />
                      <div className="grow">{appsError}</div>
                    </div>
                  ) : apps.length === 0 ? (
                    <p className="empty-inline">
                      No se encontraron accesos directos en el menú Inicio.
                    </p>
                  ) : (
                    <>
                      <div className="browser-bar">
                        <Icon name="search" size={14} className="dim" />
                        <TextInput
                          value={appFilter}
                          placeholder="Filtrar aplicaciones"
                          aria-label="Filtrar aplicaciones"
                          onChange={(event) => setAppFilter(event.target.value)}
                        />
                      </div>

                      <ul className="app-list">
                        {filteredApps.map((app) => (
                          <li key={app.path} className="app-item">
                            <span className="app-icon">
                              <Icon name="play" size={12} />
                            </span>
                            <span className="app-name truncate">{app.name}</span>
                            <span className="app-source">
                              {app.source === "user" ? "Usuario" : "Equipo"}
                            </span>
                            <Button
                              variant="ghost"
                              size="sm"
                              icon="external"
                              loading={launching === app.path}
                              disabled={launching !== null}
                              onClick={() => void launchApp(app)}
                            >
                              Abrir
                            </Button>
                          </li>
                        ))}
                      </ul>

                      {filteredApps.length === 0 ? (
                        <p className="empty-inline">Ninguna aplicación coincide con el filtro.</p>
                      ) : null}
                    </>
                  )}
                </div>
              </section>

              <div className="grid-2">
                <section className="card">
                  <header className="card-header">
                    <div className="card-heading">
                      <h2 className="card-title">Permisos de este módulo</h2>
                      <p className="card-description">Se guardan en local y se aplican al instante.</p>
                    </div>
                  </header>
                  <div className="card-body stack">
                    {PERMISSION_DEFINITIONS.filter((definition) => definition.key.startsWith("pc.")).map(
                      (definition) => (
                        <Switch
                          key={definition.key}
                          label={definition.label}
                          description={definition.description}
                          risk={definition.risk}
                          checked={Boolean(permissions[definition.key])}
                          onChange={(checked) => void togglePermission(definition.key, checked)}
                        />
                      ),
                    )}
                  </div>
                </section>

                <section className="card">
                  <header className="card-header">
                    <div className="card-heading">
                      <h2 className="card-title">Datos locales</h2>
                      <p className="card-description">Dónde vive tu información.</p>
                    </div>
                  </header>
                  <div className="card-body stack">
                    <div className="path-row">
                      <div className="grow">
                        <div className="path-label">Base de datos</div>
                        <div className="path-value mono selectable">{info?.dbPath ?? "—"}</div>
                      </div>
                      <IconButton icon="external" label="Copiar ruta" size={14} onClick={() => void copy(info?.dbPath ?? "")} />
                    </div>
                    <div className="path-row">
                      <div className="grow">
                        <div className="path-label">Carpeta de datos</div>
                        <div className="path-value mono selectable">{info?.dataDir ?? "—"}</div>
                      </div>
                    </div>
                    <p className="section-note tight">
                      Todo se guarda en este equipo. No hay sincronización en la nube.
                    </p>
                  </div>
                </section>
              </div>

              {!isDesktop ? (
                <div className="banner banner-warning">
                  <Icon name="info" size={16} />
                  <span>
                    Estás en la vista previa del navegador: la información del sistema y los
                    archivos no son reales. Ejecuta la app de escritorio para verlos.
                  </span>
                </div>
              ) : null}
            </>
          )}

          {!loading && !info ? (
            <EmptyState
              icon="alert"
              title="No se pudo leer el sistema"
              description="Revisa los permisos del módulo o vuelve a intentarlo."
              action={<Button onClick={() => window.location.reload()}>Reintentar</Button>}
            />
          ) : null}
        </div>
      </div>
    </div>
  );
}
