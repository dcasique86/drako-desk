import { useCallback, useEffect, useRef, useState } from "react";
import { CommandPalette, type SearchHit } from "@/components/CommandPalette";
import { Sidebar } from "@/components/Sidebar";
import { TitleBar } from "@/components/TitleBar";
import { findNavItem, NAV_ITEMS, type ViewId } from "@/app/navigation";
import { ChatView } from "@/features/chat/ChatView";
import { TasksView } from "@/features/tasks/TasksView";
import { HabitsView } from "@/features/habits/HabitsView";
import { FocusView } from "@/features/focus/FocusView";
import { ActivityView } from "@/features/activity/ActivityView";
import { MailView } from "@/features/mail/MailView";
import { PcView } from "@/features/pc/PcView";
import { SettingsView, type SettingsTab } from "@/features/settings/SettingsView";
import { onAppNavigate, onQuickTask } from "@/lib/bridge";

const VIEW_KEY = "drako.lastView";
const APP_VERSION = "0.1.0";

function readView(): ViewId {
  const stored = localStorage.getItem(VIEW_KEY);
  const found = NAV_ITEMS.find((item) => item.id === stored);
  return found?.id ?? "chat";
}

export function App() {
  const [view, setView] = useState<ViewId>(readView);
  const [searchOpen, setSearchOpen] = useState(false);
  const [chatTarget, setChatTarget] = useState<{ id: string; nonce: number } | null>(null);
  const [quickTaskNonce, setQuickTaskNonce] = useState(0);
  const [settingsTarget, setSettingsTarget] = useState<{
    tab: SettingsTab;
    nonce: number;
  } | null>(null);
  const nonce = useRef(0);

  const navigate = useCallback((next: ViewId) => {
    setView(next);
    localStorage.setItem(VIEW_KEY, next);
  }, []);

  useEffect(() => {
    let alive = true;
    let unlisten: (() => void) | undefined;
    void onAppNavigate((next) => {
      if (NAV_ITEMS.some((item) => item.id === next)) {
        navigate(next as ViewId);
      }
    }).then((off) => {
      if (alive) unlisten = off;
      else off();
    });
    return () => {
      alive = false;
      unlisten?.();
    };
  }, [navigate]);

  // Ctrl+Shift+Space desde cualquier aplicación: trae la ventana y deja el
  // formulario de tarea listo para escribir.
  useEffect(() => {
    let alive = true;
    let unlisten: (() => void) | undefined;
    void onQuickTask(() => {
      navigate("tasks");
      setQuickTaskNonce((current) => current + 1);
    }).then((off) => {
      if (alive) unlisten = off;
      else off();
    });
    return () => {
      alive = false;
      unlisten?.();
    };
  }, [navigate]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey)) return;
      const index = Number.parseInt(event.key, 10);
      if (Number.isNaN(index) || index < 1 || index > NAV_ITEMS.length) return;
      const target = NAV_ITEMS[index - 1];
      if (!target) return;
      event.preventDefault();
      navigate(target.id);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [navigate]);

  // Ctrl+K abre y cierra la búsqueda global desde cualquier vista.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey)) return;
      if (event.key.toLowerCase() !== "k") return;
      event.preventDefault();
      setSearchOpen((current) => !current);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // Cada resultado abre su vista. Un mensaje lleva además a su conversación
  // y un recuerdo a la pestaña de Memoria.
  const openHit = useCallback(
    (hit: SearchHit) => {
      setSearchOpen(false);
      const stamp = (nonce.current += 1);
      switch (hit.kind) {
        case "task":
          navigate("tasks");
          break;
        case "habit":
          navigate("habits");
          break;
        case "memory":
          setSettingsTarget({ tab: "memory", nonce: stamp });
          navigate("settings");
          break;
        case "message":
          setChatTarget({ id: hit.data.conversationId, nonce: stamp });
          navigate("chat");
          break;
      }
    },
    [navigate],
  );

  // Los destinos de la paleta solo viven mientras su vista está abierta: al
  // salir se limpian para que la próxima visita use el estado normal.
  useEffect(() => {
    if (view !== "chat") setChatTarget(null);
    if (view !== "settings") setSettingsTarget(null);
  }, [view]);

  const current = findNavItem(view);

  return (
    <div className="app">
      <TitleBar />
      <div className="app-body">
        <Sidebar
          current={view}
          onNavigate={navigate}
          onSearch={() => setSearchOpen(true)}
          version={APP_VERSION}
        />
        <main className="content" aria-label={current.title}>
          {view === "chat" ? (
            <ChatView onNavigate={navigate} conversationTarget={chatTarget} />
          ) : null}
          {view === "tasks" ? <TasksView quickTaskNonce={quickTaskNonce} /> : null}
          {view === "habits" ? <HabitsView /> : null}
          {view === "focus" ? <FocusView /> : null}
          {view === "activity" ? <ActivityView /> : null}
          {view === "mail" ? <MailView onNavigate={navigate} /> : null}
          {view === "pc" ? <PcView onNavigate={navigate} /> : null}
          {view === "settings" ? <SettingsView openTab={settingsTarget} /> : null}
        </main>
      </div>
      <CommandPalette
        open={searchOpen}
        onClose={() => setSearchOpen(false)}
        onOpen={openHit}
      />
    </div>
  );
}
