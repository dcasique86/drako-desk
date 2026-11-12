import { useEffect, useState, type CSSProperties } from "react";
import {
  DRAKO_MOODS,
  DrakoFace,
  drakoMood,
  useDrakoMood,
  type DrakoMood,
} from "@/components/DrakoFace";
import { MOOD_LABEL } from "@/components/drako/moods";

type Backdrop = "oscuro" | "claro" | "damero";

const BACKDROPS: { id: Backdrop; label: string; background: string }[] = [
  { id: "oscuro", label: "Oscuro", background: "var(--bg-raised)" },
  { id: "claro", label: "Claro", background: "#f2efe9" },
  {
    id: "damero",
    label: "Damero",
    background:
      "repeating-conic-gradient(#2a2a32 0% 25%, #141419 0% 50%) 50% / 22px 22px",
  },
];

const SIZES = [24, 32, 48, 64, 96, 128, 192, 256];

const ESTADOS: { label: string; hint: string; run: () => void }[] = [
  {
    label: "Reposo",
    hint: "respira y parpadea",
    run: () => drakoMood.reset(),
  },
  {
    label: "Pensando",
    hint: "esperando al proveedor",
    run: () => drakoMood.hold("lab", "thinking", 4),
  },
  {
    label: "Procesando",
    hint: "respuesta larga",
    run: () => drakoMood.hold("lab", "processing", 4),
  },
  {
    label: "Escuchando",
    hint: "micrófono activo",
    run: () => {
      drakoMood.hold("voice", "curious", 4);
      drakoMood.setLevel(0.8);
    },
  },
  {
    label: "Hablando",
    hint: "TTS en curso",
    run: () => drakoMood.hold("tts", "neutral", 4),
  },
  {
    label: "Feliz",
    hint: "respuesta recibida",
    run: () => drakoMood.react("happy", 3200),
  },
  {
    label: "Alerta",
    hint: "error recuperable",
    run: () => drakoMood.react("alert", 3200),
  },
  {
    label: "Celebrando",
    hint: "tarea completada",
    run: () => drakoMood.react("celebrating", 3200),
  },
  {
    label: "Dormido",
    hint: "de noche, sin actividad",
    run: () => drakoMood.hold("lab", "sleepy", 2),
  },
];

const card: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  alignItems: "center",
  gap: "var(--sp-2)",
  padding: "var(--sp-4)",
  borderRadius: "var(--r-lg)",
  border: "1px solid var(--border-subtle)",
  background: "var(--bg-panel)",
};

const sectionTitle: CSSProperties = {
  fontSize: "var(--fs-lg)",
  fontWeight: 600,
  marginBottom: "var(--sp-1)",
};

const hint: CSSProperties = {
  color: "var(--text-tertiary)",
  fontSize: "var(--fs-sm)",
  marginBottom: "var(--sp-4)",
};

const chip = (active: boolean): CSSProperties => ({
  padding: "6px 14px",
  borderRadius: "var(--r-full)",
  border: "1px solid",
  borderColor: active ? "var(--accent-border)" : "var(--border-subtle)",
  background: active ? "var(--accent-ghost)" : "transparent",
  color: active ? "var(--accent-soft)" : "var(--text-secondary)",
  fontSize: "var(--fs-sm)",
});

/**
 * Vista de prueba aislada: no forma parte de la navegación de Drako Desk.
 * Se abre con `npm run dev` en /drako-faces.html.
 */
export function DrakoFacesView() {
  const [backdrop, setBackdrop] = useState<Backdrop>("oscuro");
  const [speed, setSpeed] = useState(1);
  const [reduced, setReduced] = useState(false);
  const live = useDrakoMood();
  const current = BACKDROPS.find((item) => item.id === backdrop) ?? BACKDROPS[0];

  useEffect(() => {
    document.documentElement.style.setProperty("--df-speed", String(speed));
    return () => {
      document.documentElement.style.removeProperty("--df-speed");
    };
  }, [speed]);

  useEffect(() => {
    document.documentElement.classList.toggle("df-reduced", reduced);
    return () => document.documentElement.classList.remove("df-reduced");
  }, [reduced]);

  const probar = (run: () => void) => {
    drakoMood.reset();
    run();
  };

  return (
    <div style={{ minHeight: "100%" }}>
      <div style={{ maxWidth: 1080, margin: "0 auto", padding: "var(--sp-8) var(--sp-6)" }}>
        <header style={{ marginBottom: "var(--sp-7)" }}>
          <p
            style={{
              color: "var(--accent)",
              fontSize: "var(--fs-xs)",
              letterSpacing: "0.12em",
              textTransform: "uppercase",
            }}
          >
            Identidad Drako
          </p>
          <h1 style={{ fontSize: "var(--fs-2xl)", fontWeight: 650 }}>Galería de expresiones</h1>
          <p style={{ ...hint, marginTop: "var(--sp-2)", marginBottom: 0 }}>
            Vista de prueba del componente <code>DrakoFace</code>. 12 SVG aprobados, ahora con
            capas: silueta, ojos, acento y boca.
          </p>
        </header>

        <section style={{ marginBottom: "var(--sp-8)" }}>
          <h2 style={sectionTitle}>Estados en vivo</h2>
          <p style={hint}>
            El mismo motor que usa la app. Estado actual:{" "}
            <strong>{live ? MOOD_LABEL[live.mood] : "reposo"}</strong>
            {live ? ` · origen ${live.source} · prioridad ${live.priority}` : ""}.
          </p>

          <div
            style={{
              display: "flex",
              gap: "var(--sp-6)",
              alignItems: "center",
              flexWrap: "wrap",
              padding: "var(--sp-6)",
              borderRadius: "var(--r-lg)",
              border: "1px solid var(--border-subtle)",
              background: "var(--bg-panel)",
              marginBottom: "var(--sp-4)",
            }}
          >
            <DrakoFace size={180} alt="Drako en vivo" />
            <div style={{ display: "flex", flexWrap: "wrap", gap: "var(--sp-2)", flex: 1 }}>
              {ESTADOS.map((estado) => (
                <button
                  key={estado.label}
                  type="button"
                  style={chip(false)}
                  title={estado.hint}
                  onClick={() => probar(estado.run)}
                >
                  {estado.label}
                </button>
              ))}
            </div>
          </div>

          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: "var(--sp-4)",
              flexWrap: "wrap",
            }}
          >
            <label style={{ display: "flex", alignItems: "center", gap: "var(--sp-2)" }}>
              <span style={{ color: "var(--text-tertiary)", fontSize: "var(--fs-sm)" }}>
                Velocidad
              </span>
              <input
                type="range"
                min={0.25}
                max={2}
                step={0.25}
                value={speed}
                onChange={(event) => setSpeed(Number(event.target.value))}
              />
              <span style={{ fontFamily: "var(--font-mono)", fontSize: "var(--fs-xs)" }}>
                {speed}×
              </span>
            </label>

            <button
              type="button"
              style={chip(reduced)}
              aria-pressed={reduced}
              onClick={() => setReduced((value) => !value)}
            >
              Movimiento reducido
            </button>
          </div>
        </section>

        <section style={{ marginBottom: "var(--sp-8)" }}>
          <h2 style={sectionTitle}>Las 12 expresiones</h2>
          <p style={hint}>
            Todas con el mismo tamaño (96 px) para comparar el trazo. Aquí se fuerza la expresión
            para que el estado vivo no las tape.
          </p>
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fill, minmax(150px, 1fr))",
              gap: "var(--sp-4)",
            }}
          >
            {DRAKO_MOODS.map((mood) => (
              <figure key={mood} style={{ ...card, margin: 0 }}>
                <DrakoFace mood={mood} forceMood={mood} size={96} />
                <figcaption style={{ textAlign: "center" }}>
                  <div style={{ fontFamily: "var(--font-mono)", fontSize: "var(--fs-sm)" }}>
                    {mood}
                  </div>
                  <div style={{ color: "var(--text-tertiary)", fontSize: "var(--fs-xs)" }}>
                    {MOOD_LABEL[mood]}
                  </div>
                </figcaption>
              </figure>
            ))}
          </div>
        </section>

        <section style={{ marginBottom: "var(--sp-8)" }}>
          <h2 style={sectionTitle}>Tamaños y transparencia</h2>
          <p style={hint}>
            La proporción no cambia: el alto se calcula solo. Cambia el fondo para verificar que
            no hay relleno.
          </p>

          <div style={{ display: "flex", gap: "var(--sp-2)", marginBottom: "var(--sp-4)" }}>
            {BACKDROPS.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => setBackdrop(item.id)}
                aria-pressed={item.id === backdrop}
                style={chip(item.id === backdrop)}
              >
                {item.label}
              </button>
            ))}
          </div>

          <div
            style={{
              display: "flex",
              flexWrap: "wrap",
              alignItems: "flex-end",
              gap: "var(--sp-5)",
              padding: "var(--sp-6)",
              borderRadius: "var(--r-lg)",
              border: "1px solid var(--border-subtle)",
              background: current?.background,
            }}
          >
            {SIZES.map((size) => (
              <div
                key={size}
                style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 6 }}
              >
                <DrakoFace mood="neutral" forceMood="neutral" size={size} />
                <span style={{ fontFamily: "var(--font-mono)", fontSize: "var(--fs-xs)" }}>
                  {size}px
                </span>
              </div>
            ))}
          </div>
        </section>

        <section>
          <h2 style={sectionTitle}>Estado desconocido</h2>
          <p style={hint}>
            Cualquier valor no reconocido debe caer en <code>neutral</code>. Comparación lado a
            lado:
          </p>
          <div style={{ display: "flex", gap: "var(--sp-4)", flexWrap: "wrap" }}>
            <figure style={{ ...card, margin: 0 }}>
              <DrakoFace mood="neutral" forceMood="neutral" size={96} />
              <figcaption style={{ fontFamily: "var(--font-mono)", fontSize: "var(--fs-sm)" }}>
                mood=&quot;neutral&quot;
              </figcaption>
            </figure>
            <figure style={{ ...card, margin: 0 }}>
              <DrakoFace
                mood={"desconocido" as unknown as DrakoMood}
                forceMood={"desconocido" as unknown as DrakoMood}
                size={96}
              />
              <figcaption style={{ fontFamily: "var(--font-mono)", fontSize: "var(--fs-sm)" }}>
                mood=&quot;desconocido&quot;
              </figcaption>
            </figure>
            <figure style={{ ...card, margin: 0 }}>
              <DrakoFace size={96} forceMood="neutral" />
              <figcaption style={{ fontFamily: "var(--font-mono)", fontSize: "var(--fs-sm)" }}>
                sin prop mood
              </figcaption>
            </figure>
          </div>
        </section>
      </div>
    </div>
  );
}
