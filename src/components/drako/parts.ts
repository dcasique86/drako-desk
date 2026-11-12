import type { DrakoMood } from "./moods";

/**
 * Piezas de la mascota, sacadas de los 12 SVG aprobados.
 *
 * La silueta es idéntica en todas las expresiones; solo cambian los ojos y,
 * en algunas, un acento (gota de sudor, ceja, signos de procesado…). Tenerlas
 * separadas es lo que permite parpadear y mirar sin redibujar la cara.
 */

export type ArtPart =
  | { tag: "path"; d: string }
  | { tag: "ellipse"; cx: number; cy: number; rx: number; ry: number };

export interface ArtGroup {
  /** `null` equivale a `none`. */
  fill: string | null;
  stroke: string | null;
  strokeWidth?: number;
  strokeLinecap?: "round" | "square";
  strokeLinejoin?: "miter" | "round";
  parts: ArtPart[];
}

const ORANGE = "#FF7417";

export const SILHOUETTE: ArtGroup = {
  fill: null,
  stroke: ORANGE,
  strokeWidth: 15,
  strokeLinecap: "square",
  strokeLinejoin: "miter",
  parts: [
    { tag: "path", d: "M58 274 L91 74 L194 169 L256 169 L318 169 L421 74 L454 274" },
    { tag: "path", d: "M58 274 L132 342 L174 365 M454 274 L380 342 L338 365" },
  ],
};

/**
 * Boca que solo aparece mientras habla. No existe en el paquete original:
 * son dos trazos con el mismo grosor y remate que el resto.
 */
export const MOUTH: ArtGroup = {
  fill: null,
  stroke: ORANGE,
  strokeWidth: 11,
  strokeLinecap: "round",
  strokeLinejoin: "round",
  parts: [
    { tag: "path", d: "M232 334 Q256 324 280 334" },
    { tag: "path", d: "M238 345 Q256 364 274 345" },
  ],
};

const filled = (parts: ArtPart[]): ArtGroup => ({ fill: ORANGE, stroke: null, parts });
const stroked = (parts: ArtPart[], width = 15): ArtGroup => ({
  fill: null,
  stroke: ORANGE,
  strokeWidth: width,
  strokeLinecap: "round",
  strokeLinejoin: "round",
  parts,
});

/** Ojos de cada expresión, con el estilo exacto del SVG original. */
export const EYES_BY_MOOD: Record<DrakoMood, ArtGroup> = {
  neutral: filled([
    { tag: "path", d: "M108 245 L205 270 L168 324 Q145 316 108 245Z" },
    { tag: "path", d: "M404 245 L307 270 L344 324 Q367 316 404 245Z" },
  ]),
  happy: stroked([
    { tag: "path", d: "M112 276 Q157 224 202 276" },
    { tag: "path", d: "M310 276 Q355 224 400 276" },
  ]),
  focused: filled([
    { tag: "path", d: "M108 250 L205 278 L165 317 Q137 306 108 250Z" },
    { tag: "path", d: "M404 250 L307 278 L347 317 Q375 306 404 250Z" },
  ]),
  thinking: filled([
    { tag: "path", d: "M108 260 L205 282 L163 318 Q137 305 108 260Z" },
    { tag: "path", d: "M343 244 Q377 234 397 259 L371 319 Q347 307 343 244Z" },
  ]),
  sleepy: stroked([
    { tag: "path", d: "M111 292 H195" },
    { tag: "path", d: "M317 292 H401" },
  ]),
  overheated: filled([
    { tag: "path", d: "M108 260 L205 280 L165 319 Q137 306 108 260Z" },
    { tag: "path", d: "M404 260 L307 280 L347 319 Q375 306 404 260Z" },
  ]),
  thirsty: filled([
    { tag: "path", d: "M108 250 L205 278 L165 317 Q137 306 108 250Z" },
    { tag: "path", d: "M404 250 L307 278 L347 317 Q375 306 404 250Z" },
  ]),
  surprised: filled([
    { tag: "ellipse", cx: 155, cy: 286, rx: 22, ry: 49 },
    { tag: "ellipse", cx: 357, cy: 286, rx: 22, ry: 49 },
  ]),
  celebrating: stroked([
    { tag: "path", d: "M111 310 L155 267 L199 310" },
    { tag: "path", d: "M313 310 L357 267 L401 310" },
  ]),
  curious: filled([
    { tag: "path", d: "M108 260 L205 282 L163 318 Q137 305 108 260Z" },
    { tag: "ellipse", cx: 357, cy: 284, rx: 23, ry: 48 },
  ]),
  processing: filled([
    { tag: "path", d: "M108 260 L205 282 L163 318 Q137 305 108 260Z" },
    { tag: "path", d: "M307 260 L404 282 L363 318 Q337 305 307 260Z" },
  ]),
  alert: filled([
    { tag: "path", d: "M108 250 L205 278 L165 317 Q137 306 108 250Z" },
    { tag: "path", d: "M404 250 L307 278 L347 317 Q375 306 404 250Z" },
  ]),
};

/** Acentos: lo que cada expresión añade alrededor de los ojos. */
export const ACCENT_BY_MOOD: Partial<Record<DrakoMood, ArtGroup>> = {
  thinking: stroked([{ tag: "path", d: "M319 219 L394 195" }], 12),
  overheated: stroked(
    [{ tag: "path", d: "M374 210 C346 251 351 272 374 272 C397 272 402 251 374 210Z" }],
    12,
  ),
  thirsty: stroked(
    [{ tag: "path", d: "M256 300 C228 337 231 359 256 359 C281 359 284 337 256 300Z" }],
    11,
  ),
  curious: stroked([{ tag: "path", d: "M319 222 Q357 192 395 222" }], 12),
  processing: stroked([{ tag: "path", d: "M322 338 V365 M356 338 V365 M390 338 V365" }], 11),
  alert: stroked([{ tag: "path", d: "M256 220 V275 M256 303 V309" }], 14),
};

/**
 * Solo parpadean las expresiones con ojos abiertos. En `sleepy` ya están
 * cerrados y en `happy`/`celebrating` son arcos: cerrarlos se vería roto.
 */
export const BLINKS: Record<DrakoMood, boolean> = {
  neutral: true,
  happy: false,
  focused: true,
  thinking: true,
  sleepy: false,
  overheated: true,
  thirsty: true,
  surprised: true,
  celebrating: false,
  curious: true,
  processing: true,
  alert: true,
};
