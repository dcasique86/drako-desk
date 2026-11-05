import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { IslandView } from "@/island/IslandView";

import "@/styles/tokens.css";
import "@/styles/base.css";
import "@/styles/island.css";

const container = document.getElementById("root");
if (!container) throw new Error("No se encontró el contenedor #root");

createRoot(container).render(
  <StrictMode>
    <IslandView />
  </StrictMode>,
);
