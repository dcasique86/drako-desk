# Drako Desk

Asistente personal de escritorio para Windows. Aplicación nativa (Tauri 2 + Rust),
interfaz React/TypeScript con CSS propio y almacenamiento local en SQLite.

> **Estado:** versión inicial funcional (0.1.0). La interfaz, la navegación, las
> tareas, los hábitos, el enfoque, la actividad, la memoria, los permisos y
> **Drako Island** funcionan sobre una base de datos local real. La IA está
> implementada para el chat, las propuestas de tareas y la extracción de memoria,
> pero requiere una clave propia; el correo y la voz todavía no están operativos.
> La app nunca simula respuestas ni datos falsos.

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
├─ features/              chat · tasks · habits · focus · activity · mail · pc · settings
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
│  ├─ commands/           Un módulo por dominio (tasks, actions, activity, memory, chat, island, …)
│  ├─ db.rs               Conexión SQLite, migraciones versionadas, ajustes
│  ├─ ai.rs               Proveedor OpenAI-compatible + Administrador de credenciales
│  ├─ extraction.rs       Prompts y parseo de acciones de tareas y recuerdos
│  ├─ validation.rs       Validación compartida de fechas, horas y memoria
│  ├─ island.rs           Segunda ventana: geometría, región Win32 y avisos
│  ├─ models.rs           Structs serde (camelCase para el frontend)
│  ├─ error.rs            AppError con código estable para la UI
│  └─ state.rs            AppState (conexión, propuestas con TTL y límites de extracción)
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
| Shell, navegación, atajos `Ctrl+1…8` | ✅ |
| SQLite local con migraciones + WAL | ✅ |
| Tareas: crear, completar, filtrar, prioridad, fecha y hora, borrar | ✅ |
| Tareas por lenguaje natural: propuestas revisables y confirmación explícita | ⚠️ Implementado; requiere proveedor de IA con clave |
| Hábitos: crear, marcar días, rachas, objetivo semanal | ✅ |
| Enfoque: temporizador persistente, sesiones, estadísticas | ✅ |
| Actividad: tareas, hábitos y enfoque reales en 7/30/90 días | ✅ |
| Memoria local: preferencias, datos y recuerdos temporales editables | ✅ |
| Extracción de memoria desde el chat con revisión y límites | ⚠️ Implementado; requiere proveedor de IA con clave |
| Permisos granulares con confirmación | ✅ |
| Mi PC: información del sistema y explorador de carpetas permitidas | ✅ |
| Drako Island: píldora, avisos, resumen diario real y navegación a vistas | ✅ |
| Inicio automático con Windows (`tauri-plugin-autostart`) | ✅ (solo build nativa; al arrancar muestra solo la isla) |
| Chat con IA en la nube (OpenAI-compatible) | ⚠️ Implementado en Rust; requiere clave propia y no se ha podido probar sin ella |
| Clave de API en Credential Manager | ✅ (código) / requiere build nativa para probarse |
| Correo (IMAP/SMTP o Graph) | ❌ Fase 2 (interfaz y decisiones documentadas) |
| Voz (captura + TTS) | ❌ Fase 4 |
| Iniciar aplicaciones (`pc.launch_apps`) | ❌ El permiso existe; la acción no |

## Memoria y acciones de IA (Fase 3)

- **La IA solo propone.** Las tareas creadas, actualizadas o completadas desde el
  lenguaje natural aparecen como tarjetas con su fecha completa. Nada se escribe
  en SQLite hasta pulsar **Confirmar**.
- **Fechas ambiguas.** Si la confianza de la fecha es baja, la tarjeta muestra el
  día completo y bloquea la confirmación hasta que el usuario revisa o corrige.
- **Sin borrado por IA.** Solo existen `task.create`, `task.update` y
  `task.complete`. Borrar tareas sigue siendo una acción manual.
- **Propuestas efímeras.** Viven en memoria con un TTL de 10 minutos y se consumen
  una sola vez. Si la app se reinicia, desaparecen.
- **Memoria revisable.** Los recuerdos extraídos del chat se guardan como
  `pending` y se confirman o descartan desde el chat o desde Ajustes. Los
  temporales exigen fecha de caducidad; los caducados se pueden borrar.
- **Límites de coste.** La extracción se ejecuta en segundo plano, con timeout de
  15 s, 40 intentos por hora, 150 al día y un enfriamiento de 15 s por
  conversación. Cualquier fallo es silencioso y no bloquea el chat.
- **Resumen diario honesto.** Desde las 08:00 la isla muestra una vez al día las
  métricas reales de tareas, hábitos y enfoque. Sin datos no inventa números.
- `actions.without_confirmation` se ignora en esta fase.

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
- `cargo test --lib`: 43 pruebas (validación de fechas y memoria, parseo de planes
  y candidatos, propuestas con TTL, límites de extracción, rachas, avisos y
  resumen diario de la isla, rutas, esquema y permisos).
- `cargo clippy -- -D warnings` sin avisos.
- App nativa (`npm run desktop`): ventana, SQLite en modo WAL, tareas que persisten,
  permisos con confirmación, explorador de carpetas y apertura real en el Explorador.
- Drako Island: píldora 180×64 y tarjeta 560×170 recortadas de verdad en Windows
  (región Win32), siempre encima, sin foco, avisos una vez al día, resumen diario
  con métricas reales y bienvenida una vez por sesión de Windows. El resumen de
  Fase 3 se comprobó nativo a 560×170 (texto y una métrica real, sin recorte) y su
  acción «Ver actividad» abre la ventana principal en esa vista.
- Inicio con Windows: alta y baja verificadas en `HKCU\Software\Microsoft\Windows\CurrentVersion\Run`.
- Chat sin clave: muestra un aviso honesto y no inventa respuestas.
- Fase 3 en la app nativa, con clave real y la base de datos de uso diario:
  migración `user_version` 1 → 2 sin pérdida de datos (`nota` → `fact`, índices y
  columnas nuevas); propuesta de tarea desde lenguaje natural con fecha completa
  y hora, confirmación y creación real (`source = ai`, `due_date`/`due_time`
  correctos); extracción de memoria tras la respuesta del chat con dos candidatos,
  guardado de uno y descarte del otro; borrado de la tarea y del recuerdo de
  prueba con confirmación, dejando la base en su estado original.
- Proveedor saturado: la app distingue un timeout (mensaje claro y reintento) de
  un error de red, y nunca inventa respuestas ni guarda nada sin confirmación.

## Siguientes pasos

1. Ajustar los prompts con más conversaciones reales y valorar modelos alternativos
   cuando el proveedor esté saturado.
2. Correo: IMAP/SMTP primero, Microsoft Graph después, con OAuth y permiso propio.
3. Voz: captura del micrófono + STT en la nube + TTS, con indicador claro de escucha.
4. Registro de auditoría visible para las acciones sobre Windows.
5. Firmar el instalador y configurar actualizaciones.
