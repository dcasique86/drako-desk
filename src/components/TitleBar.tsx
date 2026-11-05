import { useEffect, useState } from "react";
import { Icon } from "@/components/Icon";
import { DrakoFace } from "@/components/DrakoFace";
import {
  closeWindow,
  isDesktop,
  minimizeWindow,
  toggleMaximizeWindow,
} from "@/lib/bridge";

export function TitleBar() {
  const [maximized, setMaximized] = useState(false);

  useEffect(() => {
    if (!isDesktop) return;
    let dispose: (() => void) | undefined;
    let cancelled = false;
    (async () => {
      const { getCurrentWindow } = await import("@tauri-apps/api/window");
      const win = getCurrentWindow();
      if (cancelled) return;
      setMaximized(await win.isMaximized());
      const unlisten = await win.onResized(async () => {
        setMaximized(await win.isMaximized());
      });
      if (cancelled) unlisten();
      else dispose = unlisten;
    })();
    return () => {
      cancelled = true;
      dispose?.();
    };
  }, []);

  return (
    <header className="titlebar" data-maximized={maximized}>
      <div className="titlebar-drag" data-tauri-drag-region>
        <span className="titlebar-mark" aria-hidden="true">
          <DrakoFace mood="neutral" size={23} alt="" />
        </span>
        <span className="titlebar-title">Drako Desk</span>
        <span className="titlebar-mode" data-mode={isDesktop ? "desktop" : "browser"}>
          {isDesktop ? "Escritorio" : "Vista previa · sin backend"}
        </span>
      </div>

      {isDesktop ? (
        <div className="window-controls">
          <button type="button" className="window-btn" aria-label="Minimizar" onClick={() => void minimizeWindow()}>
            <Icon name="minus" />
          </button>
          <button
            type="button"
            className="window-btn"
            aria-label={maximized ? "Restaurar" : "Maximizar"}
            onClick={() => void toggleMaximizeWindow()}
          >
            <Icon name={maximized ? "restore" : "maximize"} />
          </button>
          <button
            type="button"
            className="window-btn"
            data-variant="close"
            aria-label="Cerrar"
            onClick={() => void closeWindow()}
          >
            <Icon name="close" />
          </button>
        </div>
      ) : null}
    </header>
  );
}
