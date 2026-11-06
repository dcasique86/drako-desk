# Drako Desk

Asistente personal de escritorio para Windows. Aplicación nativa (Tauri 2 + Rust),
interfaz React/TypeScript con CSS propio y almacenamiento local en SQLite.

> **Estado:** versión inicial funcional (0.1.0). La interfaz, la navegación, las
> tareas, los hábitos, el enfoque, la memoria, los permisos y **Drako Island**
> funcionan sobre una base de datos local real. La IA, el correo y la voz tienen
> la arquitectura preparada pero **no** están operativos todavía: la app no
> simula respuestas ni datos falsos.

## Requisitos del equipo

| Herramienta | Versión probada |
|---|---|
| Windows | 10/11 (x64) |
| Node.js | 24.x |
| Rust | 1.99 (toolchain `stable-x86_64-pc-windows-msvc`) |
| MSVC Build Tools | Carga de trabajo «Desarrollo para escritorio con C++» + Windows SDK |
| WebView2 | Runtime de Evergreen (incluido en Windows 11) |

## Scripts

```bash
npm install            # dependencias del frontend
npm run dev            # solo interfaz (navegador) — sin backend real
npm run typecheck      # TypeScript estricto
npm run build          # build del frontend
npm run desktop        # app nativa en modo desarrollo (Tauri)
npm run desktop:build  # instalador NSIS en src-tauri/target/release/bundle
npm run icon           # regenera los iconos desde scripts/make-icon.mjs
```

`npm run dev` sirve la UI en `http://localhost:1420` con un backend de
`localStorage` para iterar el diseño. En ese modo la barra superior muestra
«Vista previa · sin backend» y el estado inferior «Datos temporales». Las
capacidades del sistema y la IA están desactivadas a propósito.

## Arquitectura

```
src/                      Frontend React (una sola fuente de verdad por vista)
├─ app/                   Shell, navegación y enrutado por estado
├─ components/            Iconos, primitivas de UI, overlays (toast/confirm/modal)
├─ features/              chat · tasks · habits · focus · mail · pc · settings
├─ island/                Drako Island: píldora compacta + tarjetas de aviso
├─ lib/
│  ├─ bridge.ts           Único punto de entrada al backend (invoke tipado)
│  ├─ types.ts            Contratos espejo de los structs de Rust
│  ├─ permissions.ts      Catálogo de permisos granulares
│  └─ time.ts             Fechas locales, rachas, formato
└─ styles/                tokens.css · base.css · shell.css · components.css · views.css · island.css

src-tauri/
├─ src/
│  ├─ lib.rs              Builder, plugins, estado compartido y ciclo de vida
│  ├─ commands/           Un módulo por dominio (tasks, habits, focus, chat, island, …)
│  ├─ db.rs               Conexión SQLite, migraciones versionadas, ajustes
│  ├─ ai.rs               Proveedor OpenAI-compatible + Administrador de credenciales
│  ├─ island.rs           Segunda ventana: geometría, región Win32 y avisos
│  ├─ models.rs           Structs serde (camelCase para el frontend)
│  ├─ error.rs            AppError con código estable para la UI
│  └─ state.rs            AppState (conexión + rutas)
├─ capabilities/          Permisos de ventana y plugins
└─ tauri.conf.json        Ventanas, CSP y bundle NSIS
```

### Principios

- **Un solo puente.** Toda la UI habla con Rust a través de `src/lib/bridge.ts`.
- **Errores con código.** `AppError { code, message }` permite reaccionar en la UI
  (`NO_PROVIDER`, `NO_API_KEY`, `PERMISSION_DENIED`…) sin analizar textos.
- **Migraciones versionadas.** `PRAGMA user_version` en `db.rs`; añadir una versión
  nueva es un bloque `if version < N`.
- **Permisos en el backend.** La UI oculta o deshabilita, pero la comprobación real
  ocurre en Rust antes de tocar el sistema (`db::require_permission`).
- **Nada de secretos en código.** Las claves viven en el Administrador de
  credenciales de Windows vía `keyring`; el frontend nunca las recibe de vuelta.

## Qué está implementado de verdad

| Área | Estado |
|---|---|
| Shell, navegación, atajos `Ctrl+1…7` | ✅ |
| SQLite local con migraciones + WAL | ✅ |
| Tareas: crear, completar, filtrar, prioridad, fecha, borrar | ✅ |
| Hábitos: crear, marcar días, rachas, objetivo semanal | ✅ |
| Enfoque: temporizador persistente, sesiones, estadísticas | ✅ |
| Memoria local: notas añadidas y borradas por el usuario | ✅ |
| Permisos granulares con confirmación | ✅ |
| Mi PC: información del sistema y explorador de carpetas permitidas | ✅ |
| Drako Island: segunda ventana con la mascota, avisos y ajustes propios | ✅ |
| Inicio automático con Windows (`tauri-plugin-autostart`) | ✅ (solo build nativa; al arrancar muestra solo la isla) |
| Chat con IA en la nube (OpenAI-compatible) | ⚠️ Implementado en Rust; requiere clave propia y no se ha podido probar sin ella |
| Clave de API en Credential Manager | ✅ (código) / requiere build nativa para probarse |
| Correo (IMAP/SMTP o Graph) | ❌ Fase 2 (interfaz y decisiones documentadas) |
| Voz (captura + TTS) | ❌ Fase 3 |
| Iniciar aplicaciones (`pc.launch_apps`) | ❌ El permiso existe; la acción no |

## Seguridad

- CSP restrictiva: `default-src 'self'`; el renderer no puede llamar a Internet.
- Las peticiones de IA salen desde Rust, nunca desde el WebView.
- Rutas del explorador limitadas por canonicalización a Escritorio, Documentos,
  Descargas, Imágenes, Música, Vídeos y al directorio de datos de la app.
- Acciones sensibles con confirmación explícita y ruta visible.
- Sin telemetría.

## Datos

Ruta por defecto en Windows:
`%APPDATA%\com.drako.desk\drako.db` (WAL activo). Se puede ver en **Ajustes → Datos**.

Tablas: `settings`, `tasks`, `habits`, `habit_logs`, `focus_sessions`,
`conversations`, `messages`, `memories`, `permissions`.

## Verificación (0.1.0)

Comprobado en este equipo (Windows 11, build 26300):

- `npm run typecheck` y `npm run build` sin errores.
- `cargo test --lib`: 26 pruebas (rachas, avisos de tareas y hábitos, geometría y
  sesión de arranque de la isla, texto de avisos de IA, rutas, esquema y permisos).
- `cargo clippy -- -D warnings` sin avisos.
- App nativa (`npm run desktop`): ventana, SQLite en modo WAL, tareas que persisten,
  permisos con confirmación, explorador de carpetas y apertura real en el Explorador.
- Drako Island: píldora 180×64 y tarjeta 560×170 recortadas de verdad en Windows
  (región Win32), siempre encima, sin foco, avisos una vez al día y bienvenida una
  vez por sesión de Windows.
- Inicio con Windows: alta y baja verificadas en `HKCU\Software\Microsoft\Windows\CurrentVersion\Run`.
- Chat sin clave: muestra un aviso honesto y no inventa respuestas.

## Siguientes pasos

1. Probar el chat con una clave real y ajustar el prompt de personalidad.
2. Extracción automática de recuerdos a partir de conversaciones (con revisión).
3. Correo: IMAP/SMTP primero, Microsoft Graph después, con OAuth y permiso propio.
4. Voz: captura del micrófono + STT en la nube + TTS, con indicador claro de escucha.
5. Registro de auditoría visible para las acciones sobre Windows.
6. Firmar el instalador y configurar actualizaciones.
