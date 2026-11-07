import type { IconName } from "@/components/Icon";

export type ViewId =
  | "chat"
  | "tasks"
  | "habits"
  | "focus"
  | "activity"
  | "mail"
  | "pc"
  | "settings";

export interface NavItem {
  id: ViewId;
  label: string;
  icon: IconName;
  shortcut: string;
  eyebrow: string;
  title: string;
  subtitle: string;
  group: "asistente" | "sistema";
}

export const NAV_ITEMS: NavItem[] = [
  {
    id: "chat",
    label: "Chat",
    icon: "chat",
    shortcut: "1",
    eyebrow: "Conversación",
    title: "Chat",
    subtitle: "Habla con Drako como lo harías con un amigo que sabe de todo.",
    group: "asistente",
  },
  {
    id: "tasks",
    label: "Tareas",
    icon: "tasks",
    shortcut: "2",
    eyebrow: "Pendientes",
    title: "Tareas",
    subtitle: "Lo que tienes que hacer, sin ruido alrededor.",
    group: "asistente",
  },
  {
    id: "habits",
    label: "Hábitos",
    icon: "habits",
    shortcut: "3",
    eyebrow: "Rutinas",
    title: "Hábitos",
    subtitle: "Constancia visible: marca el día y observa la racha crecer.",
    group: "asistente",
  },
  {
    id: "focus",
    label: "Enfoque",
    icon: "focus",
    shortcut: "4",
    eyebrow: "Concentración",
    title: "Enfoque",
    subtitle: "Bloques de tiempo protegidos, medidos y guardados.",
    group: "asistente",
  },
  {
    id: "activity",
    label: "Actividad",
    icon: "activity",
    shortcut: "5",
    eyebrow: "Progreso",
    title: "Actividad",
    subtitle: "Lo que has movido de verdad: tareas, hábitos y enfoque.",
    group: "asistente",
  },
  {
    id: "mail",
    label: "Correo",
    icon: "mail",
    shortcut: "6",
    eyebrow: "Bandeja",
    title: "Correo",
    subtitle: "Preparado para conectar tu cuenta cuando la integración esté lista.",
    group: "asistente",
  },
  {
    id: "pc",
    label: "Mi PC",
    icon: "pc",
    shortcut: "7",
    eyebrow: "Sistema",
    title: "Mi PC",
    subtitle: "Acceso controlado al equipo, con permisos que tú decides.",
    group: "sistema",
  },
  {
    id: "settings",
    label: "Ajustes",
    icon: "settings",
    shortcut: "8",
    eyebrow: "Configuración",
    title: "Ajustes",
    subtitle: "Drako, memoria, permisos y datos locales.",
    group: "sistema",
  },
];

export const NAV_GROUPS: { id: NavItem["group"]; label: string }[] = [
  { id: "asistente", label: "Asistente" },
  { id: "sistema", label: "Sistema" },
];

export function findNavItem(id: ViewId): NavItem {
  return NAV_ITEMS.find((item) => item.id === id) ?? NAV_ITEMS[0]!;
}
