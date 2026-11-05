/**
 * Genera el icono fuente de Drako Desk (1024×1024 PNG transparente).
 *
 * Rasteriza el SVG aprobado `drako_neutral.svg` sobre una tarjeta oscura,
 * sin redibujar la mascota ni usar dependencias. Usa Chrome o Edge en modo
 * headless, que ya están en Windows.
 *
 * Uso: node scripts/make-icon.mjs [salida]
 */
import { existsSync, readFileSync, writeFileSync, mkdtempSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const SIZE = 1024;
const OUT = process.argv[2] ?? "src-tauri/icon-source.png";
const SVG_PATH = "src/assets/drako/drako_neutral.svg";

const candidates = [
  `${process.env.ProgramFiles}\\Google\\Chrome\\Application\\chrome.exe`,
  `${process.env["ProgramFiles(x86)"]}\\Google\\Chrome\\Application\\chrome.exe`,
  `${process.env["ProgramFiles(x86)"]}\\Microsoft\\Edge\\Application\\msedge.exe`,
  `${process.env.ProgramFiles}\\Microsoft\\Edge\\Application\\msedge.exe`,
];
const browser = candidates.find((path) => path && existsSync(path));
if (!browser) {
  console.error("No se encontró Chrome ni Edge para rasterizar el icono.");
  process.exit(1);
}

// El SVG se inserta tal cual: solo se le quita la declaración XML.
const svg = readFileSync(SVG_PATH, "utf8")
  .replace(/<\?xml[^>]*\?>/g, "")
  .trim();

const html = `<!doctype html>
<html lang="es">
<head>
<meta charset="utf-8" />
<style>
  html, body {
    margin: 0;
    width: ${SIZE}px;
    height: ${SIZE}px;
    background: transparent;
    overflow: hidden;
  }
  .icon {
    width: ${SIZE}px;
    height: ${SIZE}px;
    display: grid;
    place-items: center;
    border-radius: 224px;
    background:
      radial-gradient(90% 90% at 32% 10%, rgba(255, 122, 69, 0.34), transparent 60%),
      linear-gradient(165deg, #1c1c25 0%, #0b0b0f 100%);
    box-shadow: inset 0 0 0 10px rgba(255, 122, 69, 0.26);
  }
  .icon svg {
    width: 720px;
    height: auto;
    filter: drop-shadow(0 26px 64px rgba(255, 116, 23, 0.38));
  }
</style>
</head>
<body>
  <div class="icon">${svg}</div>
</body>
</html>`;

const dir = mkdtempSync(join(tmpdir(), "drako-icon-"));
const page = join(dir, "icon.html");
writeFileSync(page, html, "utf8");

const result = spawnSync(
  browser,
  [
    "--headless=new",
    "--disable-gpu",
    "--hide-scrollbars",
    "--force-device-scale-factor=1",
    `--window-size=${SIZE},${SIZE}`,
    "--default-background-color=00000000",
    "--virtual-time-budget=2000",
    `--screenshot=${resolve(OUT)}`,
    pathToFileURL(page).href,
  ],
  { stdio: "inherit" },
);

if (result.status !== 0) {
  console.error(`La captura headless falló con código ${result.status}.`);
  process.exit(1);
}
console.log(`Icono generado: ${OUT}`);
