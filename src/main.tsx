import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "@/app/App";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import { OverlayProvider } from "@/components/Overlays";

import "@/styles/tokens.css";
import "@/styles/base.css";
import "@/styles/shell.css";
import "@/styles/components.css";
import "@/styles/views.css";
import "@/styles/search.css";

const container = document.getElementById("root");
if (!container) throw new Error("No se encontró el contenedor #root");

// En escritorio, bloquea el menú contextual del navegador salvo en campos de texto.
if ("__TAURI_INTERNALS__" in window) {
  window.addEventListener("contextmenu", (event) => {
    const target = event.target as HTMLElement | null;
    if (target?.closest("input, textarea, .selectable")) return;
    event.preventDefault();
  });
}

createRoot(container).render(
  <StrictMode>
    <ErrorBoundary>
      <OverlayProvider>
        <App />
      </OverlayProvider>
    </ErrorBoundary>
  </StrictMode>,
);
