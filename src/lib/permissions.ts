import type { PermissionDefinition, PermissionKey } from "./types";

export const PERMISSION_DEFINITIONS: PermissionDefinition[] = [
  {
    key: "pc.system_info",
    label: "Leer información del sistema",
    description: "Nombre del equipo, versión de Windows, CPU, memoria y uso de disco.",
    risk: "low",
    requiresConfirmation: false,
  },
  {
    key: "pc.read_files",
    label: "Explorar archivos y carpetas",
    description:
      "Listar el contenido de las carpetas permitidas (Escritorio, Documentos, Descargas, Imágenes, Música, Vídeos). Drako nunca lee el contenido de los archivos en esta versión.",
    risk: "medium",
    requiresConfirmation: true,
  },
  {
    key: "pc.open_paths",
    label: "Abrir carpetas y archivos",
    description: "Abrir en el Explorador de Windows una ruta que Drako te proponga.",
    risk: "medium",
    requiresConfirmation: true,
  },
  {
    key: "pc.launch_apps",
    label: "Iniciar aplicaciones",
    description:
      "Permite iniciar aplicaciones desde sus accesos directos del menú Inicio. Cada inicio pide confirmación con la ruta visible. No se ejecutan rutas arbitrarias ni comandos.",
    risk: "high",
    requiresConfirmation: true,
  },
  {
    key: "pc.microphone",
    label: "Usar el micrófono",
    description:
      "Permite grabar tu voz cuando pulses el micrófono del chat. El audio se envía al proveedor de IA para transcribirlo y nunca se guarda en disco.",
    risk: "medium",
    requiresConfirmation: true,
  },
  {
    key: "actions.without_confirmation",
    label: "Actuar sin confirmación",
    description:
      "Permite ejecutar acciones sensibles sin preguntar cada vez. Solo recomendable cuando confías plenamente en el flujo.",
    risk: "high",
    requiresConfirmation: true,
  },
];

export function permissionLabel(key: PermissionKey): string {
  return PERMISSION_DEFINITIONS.find((item) => item.key === key)?.label ?? key;
}
