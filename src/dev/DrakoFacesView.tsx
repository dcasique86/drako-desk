import { useState, type CSSProperties } from "react";
import { DRAKO_MOODS, DrakoFace, type DrakoMood } from "@/components/DrakoFace";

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

/**
 * Vista de prueba aislada: no forma parte de la navegación de Drako Desk.
 * Se abre con `npm run dev` en /drako-faces.html.
 */
export function DrakoFacesView() {
  const [backdrop, setBackdrop] = useState<Backdrop>("oscuro");
  const current = BACKDROPS.find((item) => item.id === backdrop) ?? BACKDROPS[0];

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
            Vista de prueba del componente <code>DrakoFace</code>. 12 SVG aprobados, proporción
            original 512 × 420 y fondo transparente.
          </p>
        </header>

        <section style={{ marginBottom: "var(--sp-8)" }}>
          <h2 style={sectionTitle}>Las 12 expresiones</h2>
          <p style={hint}>Todas con el mismo tamaño (96 px) para comparar el trazo.</p>
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fill, minmax(150px, 1fr))",
              gap: "var(--sp-4)",
            }}
          >
            {DRAKO_MOODS.map((mood) => (
              <figure key={mood} style={{ ...card, margin: 0 }}>
                <DrakoFace mood={mood} size={96} />
                <figcaption style={{ textAlign: "center" }}>
                  <div style={{ fontFamily: "var(--font-mono)", fontSize: "var(--fs-sm)" }}>
                    {mood}
                  </div>
                  <div style={{ color: "var(--text-tertiary)", fontSize: "var(--fs-xs)" }}>
                    SVG original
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
                style={{
                  padding: "6px 14px",
                  borderRadius: "var(--r-full)",
                  border: "1px solid",
                  borderColor:
                    item.id === backdrop ? "var(--accent-border)" : "var(--border-subtle)",
                  background: item.id === backdrop ? "var(--accent-ghost)" : "transparent",
                  color: item.id === backdrop ? "var(--accent-soft)" : "var(--text-secondary)",
                  fontSize: "var(--fs-sm)",
                }}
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
                <DrakoFace mood="neutral" size={size} />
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
              <DrakoFace mood="neutral" size={96} />
              <figcaption style={{ fontFamily: "var(--font-mono)", fontSize: "var(--fs-sm)" }}>
                mood=&quot;neutral&quot;
              </figcaption>
            </figure>
            <figure style={{ ...card, margin: 0 }}>
              <DrakoFace mood={"desconocido" as unknown as DrakoMood} size={96} />
              <figcaption style={{ fontFamily: "var(--font-mono)", fontSize: "var(--fs-sm)" }}>
                mood=&quot;desconocido&quot;
              </figcaption>
            </figure>
            <figure style={{ ...card, margin: 0 }}>
              <DrakoFace size={96} />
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
