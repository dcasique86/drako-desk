/**
 * Genera el icono fuente de Drako Desk (1024×1024 PNG) sin dependencias:
 * encoder PNG mínimo con zlib nativo de Node.
 *
 * Uso: node scripts/make-icon.mjs [salida]
 */
import { deflateSync } from "node:zlib";
import { writeFileSync } from "node:fs";

const SIZE = 1024;
const OUT = process.argv[2] ?? "src-tauri/icon-source.png";

const crcTable = new Uint32Array(256);
for (let n = 0; n < 256; n += 1) {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  crcTable[n] = c >>> 0;
}

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) crc = crcTable[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const typeBuffer = Buffer.from(type, "ascii");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuffer, data])), 0);
  return Buffer.concat([length, typeBuffer, data, crc]);
}

function encodePng(width, height, rgba) {
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    raw[y * (stride + 1)] = 0;
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

const clamp01 = (value) => Math.min(1, Math.max(0, value));

function roundedRectCoverage(x, y, inset, radius) {
  const min = inset;
  const max = SIZE - inset;
  if (x < min - 1 || x > max + 1 || y < min - 1 || y > max + 1) return 0;
  const dx = Math.max(min + radius - x, 0, x - (max - radius));
  const dy = Math.max(min + radius - y, 0, y - (max - radius));
  const distance = Math.hypot(dx, dy);
  return clamp01(radius - distance + 0.5);
}

function diamondCoverage(x, y, half, cornerRadius) {
  const dx = Math.abs(x - SIZE / 2);
  const dy = Math.abs(y - SIZE / 2);
  const distance = (dx + dy - half) / Math.SQRT2;
  const rounding = cornerRadius * (dx / (dx + dy + 0.0001));
  return clamp01(-distance + rounding + 0.5);
}

const pixels = Buffer.alloc(SIZE * SIZE * 4);

const INSET = 56;
const RADIUS = 232;

for (let y = 0; y < SIZE; y += 1) {
  for (let x = 0; x < SIZE; x += 1) {
    const index = (y * SIZE + x) * 4;
    const cover = roundedRectCoverage(x + 0.5, y + 0.5, INSET, RADIUS);
    if (cover <= 0) continue;

    // Degradado diagonal brasa
    const t = clamp01((x * 0.55 + y * 0.85) / (SIZE * 1.4));
    let r = 255 + (198 - 255) * t;
    let g = 163 + (70 - 163) * t;
    let b = 122 + (26 - 122) * t;

    // Luz superior izquierda
    const glow = clamp01(1 - Math.hypot(x - 300, y - 250) / 620) ** 2;
    r += (255 - r) * glow * 0.35;
    g += (222 - g) * glow * 0.35;
    b += (196 - b) * glow * 0.35;

    // Marca: rombo oscuro con núcleo de brasa
    const dark = diamondCoverage(x + 0.5, y + 0.5, 262, 34);
    const core = diamondCoverage(x + 0.5, y + 0.5, 104, 14);

    if (dark > 0) {
      r = r * (1 - dark) + 26 * dark;
      g = g * (1 - dark) + 10 * dark;
      b = b * (1 - dark) + 6 * dark;
    }
    if (core > 0) {
      r = r * (1 - core) + 255 * core;
      g = g * (1 - core) + 138 * core;
      b = b * (1 - core) + 76 * core;
    }

    pixels[index] = Math.round(r);
    pixels[index + 1] = Math.round(g);
    pixels[index + 2] = Math.round(b);
    pixels[index + 3] = Math.round(cover * 255);
  }
}

writeFileSync(OUT, encodePng(SIZE, SIZE, pixels));
console.log(`Icono generado: ${OUT}`);
