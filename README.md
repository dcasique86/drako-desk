# Drako Desk

Asistente personal de escritorio para Windows. Aplicación nativa (Tauri 2 + Rust),
interfaz React/TypeScript con CSS propio y almacenamiento local en SQLite.

> **Estado:** versión inicial funcional (0.1.0). La interfaz, la navegación, las
> tareas, los hábitos, el enfoque, la actividad, la memoria, los permisos,
> **Drako Island**, los **recordatorios**, la **bandeja del sistema**, el **atajo
> global**, las **copias de seguridad** con restauración guiada y el **registro
> de diagnóstico** funcionan sobre una base de datos local real. La IA está
> implementada para el chat, las propuestas de tareas, la extracción de memoria y
> el dictado, pero requiere una clave propia. La voz y la lectura en voz alta ya
> funcionan; el correo real es lo único que sigue pendiente de su fase. La app
> nunca simula respuestas ni datos falsos.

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
├─ island/                Drako Island: burbuja compacta + tarjetas de aviso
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
│  ├─ tray.rs             Icono y menú de la bandeja del sistema
│  ├─ shortcuts.rs        Atajo global `Ctrl+Shift+Space` y su estado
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
| Drako Island: burbuja con la cara, avisos, resumen diario real, arrastre y navegación a vistas | ✅ |
| Inicio automático con Windows (`tauri-plugin-autostart`) | ✅ (solo build nativa; al arrancar muestra solo la isla) |
| Chat con IA en la nube (OpenAI-compatible) | ✅ Probado con clave real |
| Clave de API en Credential Manager | ✅ Probado en build nativa |
| Correo (IMAP/SMTP o Graph) | ❌ Fase 2 (interfaz y decisiones documentadas) |
| Voz: dictado STT y lectura TTS con SAPI | ✅ Fase 4 |
| Probar conexión y elegir modelo desde Ajustes | ✅ |
| Iniciar aplicaciones (`pc.launch_apps`) | ✅ Solo accesos directos del menú Inicio, con confirmación |
| Recordatorios: tareas con hora avisan en la isla | ✅ Completar o posponer desde el aviso |
| Búsqueda global `Ctrl+K`: tareas, hábitos, recuerdos y mensajes | ✅ Índice FTS5 local, resultados agrupados |
| Auditoría de acciones sobre Windows | ✅ Registro local de carpetas exploradas, rutas abiertas y apps iniciadas |
| Copias de seguridad locales | ✅ Crear, listar, restaurar y borrar; 10 más recientes, con `integrity_check` y red de seguridad previa |
| Registro de diagnóstico local | ✅ Rotativo (2 MB × 5), sin claves ni contenido privado |
| Instancia única | ✅ Abrirla de nuevo trae al frente la ventana existente |
| Bandeja del sistema y atajo global | ✅ Menú Abrir/Isla/Salir y `Ctrl+Shift+Space` para una tarea nueva |
| Posponer tareas y deshacer borrado | ✅ Presets de hora local y ventana de 5 s para restaurar |
| Recordar tamaño y posición de la ventana | ✅ `tauri-plugin-window-state`; la isla queda excluida |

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

## Voz, proveedor y aplicaciones (Fase 4)

- **Dictado pulsar-para-empezar / pulsar-para-parar.** Indicador rojo, temporizador,
  medidor de nivel, cancelar y tope de 60 s. El micrófono nunca se enciende al
  iniciar Drako: exige el permiso `pc.microphone` y un clic explícito.
- **El audio no toca el disco.** Se mantiene en memoria, se envía al proveedor
  configurado como `input_audio` y se borra al transcribir, cancelar o cerrar.
  Un fallo conserva el clip para reintentar sin volver a grabar.
- **Mismo modelo que el chat.** La transcripción usa la misma URL, clave y modelo:
  no hay un segundo proveedor de voz. Límites: 60 s por clip, 20 por hora y 100 al día.
- **Lectura en voz alta solo a petición.** Apagada por defecto; cada respuesta
  muestra «Escuchar» y se puede detener al instante. Usa SAPI mediante un proceso
  oculto de PowerShell, sin ventanas.
- **Probar conexión.** Ajustes lista los modelos reales del proveedor, prueba el
  guardado con una petición mínima y muestra la latencia o el error exacto. Cualquier
  modelo de la lista se puede probar y aplicar sin editarlo a mano.
- **Iniciar aplicaciones.** Solo accesos directos del menú Inicio (usuario o equipo),
  validados en Rust. Nunca rutas arbitrarias ni comandos; cada inicio pide
  confirmación con la ruta visible.

## Recordatorios

- **Una tarea con hora es un recordatorio.** No hay una entidad aparte: al poner
  fecha y hora, Drako avisa a esa hora. Sin hora no hay aviso.
- **Accionable desde la isla.** El aviso ofrece «Hecho», «Posponer 10 min» y
  «Ver tarea». Posponer no cambia la hora original: solo mueve el aviso.
- **No se pierde.** El aviso de un recordatorio no se cierra solo; espera a que
  lo atiendas. Los que quedaron más de 6 horas atrás se descartan para no
  acumular avisos viejos al abrir la app.
- **Si la isla está apagada**, se usa una notificación de Windows. En la build de
  desarrollo Windows no registra el identificador de la app, así que la
  notificación puede no aparecer: es una limitación del modo desarrollo, no del
  código.
- **La app debe estar en ejecución.** El inicio automático de la build instalada
  cubre el caso normal.
- **Ajuste.** «Recordatorios de tareas» en Ajustes → Isla.

## Búsqueda global

- **`Ctrl+K` en cualquier vista.** Abre la paleta; el mismo atajo la cierra, igual
  que `Esc`. El botón «Buscar» de la barra lateral hace lo mismo.
- **Todo se busca en local.** SQLite FTS5 indexa títulos y notas de tareas, nombres
  de hábitos, recuerdos y mensajes. No hay nube, ni claves, ni dependencias nuevas:
  la consulta sale de la base que ya existe.
- **Búsqueda tolerante.** Cada palabra se busca como prefijo y deben aparecer
  todas; los acentos no importan («azucar» encuentra «azúcar»). Las palabras vacías
  del español («el», «de», «que»…) se descartan cuando hay más de una.
- **Resultados agrupados.** Tareas, Hábitos, Recuerdos y Mensajes, con seis como
  máximo por grupo y ordenados por relevancia. Las coincidencias se resaltan.
- **Acción desde el resultado.** `Enter` o un clic abren el elemento en su sitio:
  tarea → Tareas, hábito → Hábitos, recuerdo → Ajustes → Memoria y mensaje → Chat
  con esa conversación ya seleccionada. Las flechas mueven la selección.
- **Consultas seguras.** El texto se convierte en tokens alfanuméricos (máximo 8
  palabras y 120 caracteres) y viaja como parámetro `MATCH`; nunca se interpola en
  el SQL. Un intento de inyección se trata como una búsqueda sin resultados.
- **El índice se mantiene solo.** Disparadores en `tasks`, `habits`, `memories`,
  `messages` y `conversations` lo actualizan al crear, editar y borrar. La
  migración `user_version` 3 → 4 indexa además los datos que ya existían.
- **Modo navegador.** El mock busca sobre `localStorage` con la misma
  normalización (minúsculas y sin acentos) para poder revisar el diseño sin
  backend.

## Registro de acciones

- **Qué queda anotado.** Cada vez que Drako explora una carpeta, abre una ruta o
  inicia una aplicación desde Mi PC, se guarda la ruta, la hora y el resultado. Es
  un historial local, sin telemetría.
- **También lo que no salió.** Si faltaba un permiso o la ruta estaba fuera de las
  carpetas permitidas, la entrada queda como «Denegado» o «Error» con el motivo a
  la vista. Sirve para entender por qué una acción no ocurrió.
- **Qué no se registra.** El contenido de los archivos ni las lecturas internas que
  no sean una acción confirmada. La carga inicial de Mi PC no cuenta como visita:
  solo las carpetas que abres explícitamente.
- **Acotado por diseño.** Se conservan las últimas 500 acciones; Ajustes muestra
  las 100 más recientes. No crece sin límite ni se sincroniza con nada.
- **Se borra cuando quieras.** Ajustes → Datos → «Borrar registro», con
  confirmación. Las próximas acciones se siguen anotando.

## Drako Island

- **Solo la cara.** La burbuja compacta (76 × 76) muestra únicamente la imagen de
  Drako: sin nombre ni etiqueta de estado. El clic abre Drako Desk y Mayús+clic
  sale de la aplicación.
- **Se mueve a cualquier parte.** Arrastra la burbuja con el ratón para colocarla
  donde quieras del escritorio, incluidos otros monitores. Un arrastre no cuenta
  como clic.
- **La posición se recuerda.** Al soltar se guarda en la base local y se restaura
  al arrancar. Si el monitor desaparece o la posición queda fuera de pantalla, la
  burbuja reaparece dentro del área visible más cercana.
- **Los avisos no la mueven.** Las tarjetas de aviso se abren alrededor de la
  burbuja y, al cerrarse, esta vuelve exactamente al sitio donde la dejaste.

## Acceso diario

- **Bandeja del sistema.** El icono de Drako vive junto al reloj: un clic izquierdo
  abre la ventana principal y el menú ofrece **Abrir Drako**, **Mostrar u ocultar
  isla** (o «Isla desactivada») y **Salir**. El elemento de la isla se reconstruye
  cuando cambia el ajuste o su visibilidad.
- **Atajo global.** `Ctrl+Shift+Space` trae Drako al frente y deja el cursor en el
  campo de nueva tarea desde cualquier aplicación. Si otra app ya usa la
  combinación, Drako sigue funcionando y Ajustes → Atajos lo avisa; el atajo se
  registra una vez al arrancar.
- **Posponer rápido.** Cada tarea pendiente ofrece «En una hora», «Esta noche»
  (20:00), «Mañana» (09:00) y «Fin de semana» (sábado 10:00; si ya pasó, domingo).
  Las fechas se calculan en Rust con la hora local y el recordatorio se rearma.
- **Deshacer borrado.** Al eliminar una tarea, el aviso ofrece **Deshacer** durante
  5 segundos. La fila se reinserta con el mismo id, sin duplicar ni tocar el índice
  de búsqueda.
- **Ventana recordada.** `tauri-plugin-window-state` restaura tamaño y posición de
  la ventana principal. La isla queda excluida: sigue usando su propia posición y
  geometría.

## Mascota viva

- **Un solo motor, todas las caras.** La barra lateral, la barra de título, el chat y
  la isla comparten el mismo estado de expresión. La ventana principal lo publica y
  la isla lo recibe por `drako://mood`: son webviews distintas.
- **Capas, no imágenes.** Los 12 SVG se normalizaron en silueta, ojos, acento y boca.
  Eso permite parpadear, mirar al puntero y mover la boca sin redibujar la cara.
- **Expresiones conectadas a lo que hace.** Enviar un mensaje → pensando; espera
  larga → procesando; micrófono → atento con los ojos al nivel de voz; TTS →
  hablando; tarea completada → celebrando; error → alerta; de noche → dormido.
- **La intención del mensaje decide la cara.** Reglas locales (sin tokens ni
  latencia): saludo → feliz, pregunta → curioso, queja → alerta, tema técnico →
  concentrado. El texto de la respuesta nunca cambia.
- **Movimiento respetuoso.** Solo `transform` y `opacity`; con
  `prefers-reduced-motion` se apaga todo menos la opacidad. La respiración en la
  isla se queda dentro del recorte circular de 76×76.
- **Laboratorio.** `/drako-faces.html` permite probar los nueve estados, cambiar la
  velocidad y simular movimiento reducido sin tocar código.

## Seguridad

- CSP restrictiva: `default-src 'self'`; el renderer no puede llamar a Internet.
- Las peticiones de IA salen desde Rust, nunca desde el WebView.
- Rutas del explorador limitadas por canonicalización a Escritorio, Documentos,
  Descargas, Imágenes, Música, Vídeos y al directorio de datos de la app.
- Acciones sensibles con confirmación explícita y ruta visible.
- Cada acción sobre Windows queda en un registro local visible y borrable.
- Sin telemetría.

## Datos

Ruta por defecto en Windows:
`%APPDATA%\com.drako.desk\drako.db` (WAL activo). Se puede ver en **Ajustes → Datos**.

Tablas: `settings`, `tasks`, `habits`, `habit_logs`, `focus_sessions`,
`conversations`, `messages`, `memories`, `permissions`, `action_log` y el índice
de búsqueda `search_fts` (tabla virtual FTS5, reconstruible desde las demás).

### Copias de seguridad

- **Dónde.** `%APPDATA%\com.drako.desk\backups\drako-AAAAMMDD-HHMMSS.db`.
- **Cómo.** `VACUUM INTO` sobre la conexión abierta: la copia es consistente
  aunque la base esté en WAL. Después se abre y se verifican
  `PRAGMA integrity_check`, la versión del esquema y la tabla `settings`; si algo
  falla, el archivo se borra y no queda una copia falsa.
- **Cuántas.** Se conservan las 10 más recientes; las anteriores se eliminan al
  crear una nueva. Ajustes → Datos permite crear, abrir la carpeta y borrar
  copias con confirmación.
- **Restaurar.** Desde Ajustes → Datos, el botón de cada copia pide confirmación.
  Antes de tocar nada se crea una copia del estado actual (la «red de seguridad»),
  la restauración se aplica página a página con la API de backup de SQLite —sin
  cerrar la conexión ni pelear con WAL— y, si la copia venía de un esquema
  anterior, se migra al vuelo. Al terminar la app se recarga y la copia de
  seguridad queda listada por si hace falta volver atrás. Una copia de un
  esquema más nuevo que esta versión se rechaza en lugar de dejar la base a
  medias.

### Diagnóstico

- **Dónde.** `%LOCALAPPDATA%\com.drako.desk\logs\drako.log`.
- **Qué se escribe.** Arranque y versión de esquema, copias creadas,
  restauradas y borradas, recordatorios y resumen diario entregados, y códigos
  de error de IA y voz (`AI_TIMEOUT`, `RATE_LIMITED`, `VOICE_*`…).
- **Qué no se escribe.** Títulos de tareas, mensajes de chat, recuerdos, rutas
  completas del perfil ni claves de API. Los errores del proveedor se anotan
  por código, nunca por cuerpo.
- **Rotación.** 2 MB por archivo; se conservan los cinco anteriores.

La app es de instancia única: abrirla de nuevo trae al frente la ventana que ya
está viva en lugar de crear una segunda isla u otro proceso sobre la misma base.

## Verificación (0.1.0)

Comprobado en este equipo (Windows 11, build 26300):

- `npm run typecheck` y `npm run build` sin errores.
- `cargo test --lib`: 91 pruebas (validación de fechas y memoria, parseo de planes
  y candidatos, propuestas con TTL, límites de extracción, rachas, avisos y
  resumen diario de la isla, geometría y ajuste a pantalla de la isla, rutas,
  esquema, permisos, WAV y remuestreo de voz, presupuesto de dictado, listado de
  modelos, accesos directos, expresiones, recordatorios, búsqueda FTS5, registro
  de acciones y las cuatro posposiciones rápidas).
- `cargo clippy --all-targets` sin avisos.
- App nativa (`npm run desktop`): ventana, SQLite en modo WAL, tareas que persisten,
  permisos con confirmación, explorador de carpetas y apertura real en el Explorador.
- Drako Island: burbuja 76×76 (solo la cara) y tarjeta 560×170 recortadas de verdad
  en Windows (región Win32), siempre encima, sin foco, arrastrable a cualquier
  posición con la posición persistida, avisos una vez al día, resumen diario con
  métricas reales y bienvenida una vez por sesión de Windows.
- Isla nativa: la burbuja 76×76 no muestra texto; el arrastre la llevó de (922, 12)
  a (262, 262), la posición quedó guardada y se restauró tras reiniciar la app.
  Un clic sigue abriendo Drako Desk y soltar un arrastre no dispara ese clic. El resumen de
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
- Fase 4: dictado real extremo a extremo con WAV sintetizado (texto exacto con
  acentos), lectura SAPI con `-EncodedCommand` oculto (Sabina es-MX y Zira en-US),
  UI nativa con permiso de micrófono bloqueado por defecto y TTS apagado. El mock
  de navegador rechaza los comandos de voz con `NOT_DESKTOP`.
- Proveedor real: 62 modelos listados y `gemini-3.5-flash` respondiendo en 2,7 s
  desde «Probar conexión». Los modelos saturados (`3.8-flash`, `3.7-flash`) se
  detectan con su error exacto en lugar de romper el chat.
- Accesos directos: 138 aplicaciones detectadas en el menú Inicio de este equipo;
  se acepta un `.lnk` real y se rechaza `C:\Windows\notepad.exe`.
- Mascota: las 12 expresiones se compararon una a una con los SVG aprobados en
  `/drako-faces.html`; parpadeo, mirada, boca y reacciones se verificaron en el
  navegador, y el interruptor de movimiento reducido desactiva toda animación.
- Recordatorio real: una tarea creada para dentro de 45 s en la base de uso diario
  fue marcada por el planificador a la hora exacta (`reminded_at` quedó
  registrado) y no se repitió. La tarea de prueba se borró después.
- Migración `user_version` 2 → 3: las columnas `reminded_at` y `snoozed_until`
  se añaden sin tocar las tareas existentes.
- Migración `user_version` 3 → 4 aplicada sobre la base de uso diario:
  `user_version = 4` y `search_fts` con las filas que ya existían (1 hábito,
  1 recuerdo y 8 mensajes en este equipo). `MATCH` por prefijo devolvió «tomar
  agua», «respuestas cortas» y los mensajes «hola»; los disparadores mantienen el
  índice al editar y borrar.
- Búsqueda global en el navegador integrado: `Ctrl+K` abre y cierra, `Esc` cierra,
  las flechas mueven la selección y `Enter` abre el resultado. Tarea → Tareas,
  hábito → Hábitos, recuerdo → Ajustes → Memoria y mensaje → Chat con su
  conversación seleccionada (se comprobó con dos conversaciones: la elegida
  sustituye a la más reciente). «azucar» encontró «azúcar» y los acentos no
  afectaron al resto. Sin errores de consola; los datos de prueba se borraron del
  mock al terminar.
- Migración `user_version` 4 → 5 aplicada sobre la base de uso diario:
  `user_version = 5` con la tabla `action_log` y su índice, vacía al empezar.
- Registro de acciones en el navegador integrado: la vista muestra ruta, tipo,
  hora relativa, resultado y motivo; «Borrar registro» pide confirmación, deja la
  lista vacía y avisa con un toast; el botón se desactiva cuando no hay entradas.
  Sin errores de consola y con el mock restaurado al terminar.
- Carpetas exploradas en la app nativa: abrir «Documentos» desde Mi PC escribió una
  entrada `list_dir` con resultado «Hecho» en `action_log` (ruta
  `C:\Users\Denis Casique\Documents`) y la fila «Explorar carpeta» apareció en
  Ajustes → Datos. La carga inicial de Mi PC no dejó entrada: solo cuenta lo que se
  abre explícitamente.
- Instancia única: con la app abierta se lanzó otra vez `target\debug\drako-desk.exe`
  y siguió habiendo un solo proceso; la ventana existente pasó al frente, sin una
  segunda isla.
- Copias de seguridad en la app nativa: Ajustes → Datos creó
  `drako-20261120-133707.db` (152 KB). Abierta con SQLite conservó
  `user_version = 5`, `integrity_check = ok` y los mismos recuentos que la base viva
  (1 hábito, 1 recuerdo, 10 mensajes, 18 ajustes, 1 acción). El borrado pidió
  confirmación con el nombre y dejó la carpeta vacía; una segunda copia quedó como
  respaldo y «Abrir carpeta» mostró `backups` en el Explorador.
- Restauración de copias: 94 pruebas de Rust (antes 91). Las nuevas comprueban que
  la copia recupera los datos, que los cambios posteriores desaparecen, que la
  red de seguridad conserva el estado sustituido, que una copia de un esquema más
  nuevo se rechaza y que una copia dañada no toca la base viva. El botón de la
  interfaz está pendiente de una comprobación manual en la app nativa.
- Registro de diagnóstico: el logger solo se instala en el arranque de la app, así
  que las pruebas no escriben archivos. La rotación y el saneado se revisaron por
  código: solo se registran códigos, estados y nombres de archivo.
- CI: `.github/workflows/ci.yml` ejecuta `npm ci`, `npm run build`,
  `cargo test --lib` y `cargo clippy --all-targets -D warnings` en cada push a
  `master` y en cada pull request.
- Proveedor saturado: la app distingue un timeout (mensaje claro y reintento) de
  un error de red, y nunca inventa respuestas ni guarda nada sin confirmación.
- Bandeja del sistema en la app nativa: el menú mostró **Abrir Drako / Isla
  desactivada / Salir** con la isla apagada; al activarla desde Ajustes cambió a
  **Ocultar isla**, y tras ocultarla desde la propia bandeja pasó a **Mostrar
  isla**. «Abrir Drako» trajo la ventana al frente y «Salir» terminó el proceso.
- Atajo global: `Ctrl+Shift+Space` enviado con `keybd_event` desde otra ventana
  abrió Tareas con el cursor en el campo; Ajustes → Atajos mostró **Activo**. Con
  la combinación ocupada el estado sería **No disponible** y la app seguiría
  funcionando.
- Posponer y deshacer en la app nativa: una tarea de prueba sin fecha pasó a
  `2026-11-29 09:00` con «Mañana» (hora local en Rust, recordatorio rearmado) y
  el borrado desde la fila mostró el aviso con **Deshacer**; al pulsarlo la fila
  volvió con el mismo id y su fecha. La tarea de prueba se borró después.
- Ventana recordada: la ventana principal se movió a (120, 90) y 1040×660, se
  salió desde la bandeja y `.window-state.json` guardó solo `main`. Al reabrir,
  la ventana apareció exactamente en esa posición y tamaño, y la isla siguió en
  su posición propia (1844, 238 · 76×76) sin verse afectada.

## Siguientes pasos

1. Ajustar los prompts con más conversaciones reales y seguir usando «Probar
   conexión» para elegir modelos cuando el proveedor esté saturado.
2. Correo: IMAP/SMTP primero, Microsoft Graph después, con OAuth y permiso propio.
3. Firmar el instalador y configurar actualizaciones.
