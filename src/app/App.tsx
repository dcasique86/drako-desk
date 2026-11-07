import { useCallback, useEffect, useState } from "react";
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
import { SettingsView } from "@/features/settings/SettingsView";
import { onAppNavigate } from "@/lib/bridge";

const VIEW_KEY = "drako.lastView";
const APP_VERSION = "0.1.0";

function readView(): ViewId {
  const stored = localStorage.getItem(VIEW_KEY);
  const found = NAV_ITEMS.find((item) => item.id === stored);
  return found?.id ?? "chat";
}

export function App() {
  const [view, setView] = useState<ViewId>(readView);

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

  const current = findNavItem(view);

  return (
    <div className="app">
      <TitleBar />
      <div className="app-body">
        <Sidebar current={view} onNavigate={navigate} version={APP_VERSION} />
        <main className="content" aria-label={current.title}>
          {view === "chat" ? <ChatView onNavigate={navigate} /> : null}
          {view === "tasks" ? <TasksView /> : null}
          {view === "habits" ? <HabitsView /> : null}
          {view === "focus" ? <FocusView /> : null}
          {view === "activity" ? <ActivityView /> : null}
          {view === "mail" ? <MailView onNavigate={navigate} /> : null}
          {view === "pc" ? <PcView onNavigate={navigate} /> : null}
          {view === "settings" ? <SettingsView /> : null}
        </main>
      </div>
    </div>
  );
}
