import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { DrakoFacesView } from "@/dev/DrakoFacesView";

import "@/styles/tokens.css";
import "@/styles/base.css";

const container = document.getElementById("root");
if (!container) throw new Error("No se encontró el contenedor #root");

// La app real vive en una ventana fija; esta vista de prueba necesita scroll.
document.documentElement.style.height = "auto";
document.body.style.height = "auto";
document.body.style.overflowY = "auto";
container.style.height = "auto";

createRoot(container).render(
  <StrictMode>
    <DrakoFacesView />
  </StrictMode>,
);
