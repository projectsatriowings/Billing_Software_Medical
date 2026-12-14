// Builds the Windows app icon (electron/assets/icon.ico) and electron/assets/icon.png from the
// brand logo, so the installer, desktop shortcut, taskbar and window all use the current logo.
// Renders a rounded-edge white squircle card (22% corner radius, subtle border, centered logo)
// across all standard Windows icon sizes (16-256 px) so small icons stay sharp.
//
// Usage: node scripts/make-app-icon.mjs [source.png]   (default: client/public/logo-transparent.png)
import fs from 'node:fs';
import path from 'node:path';
import { createCanvas, loadImage } from '@napi-rs/canvas';

const src = path.resolve(process.argv[2] || 'client/public/logo-transparent.png');
const outIco = path.resolve('electron/assets/icon.ico');
const outPng = path.resolve('electron/assets/icon.png');
const SIZES = [16, 24, 32, 48, 64, 128, 256];

const img = await loadImage(fs.readFileSync(src));

function drawRoundedRectPath(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

export async function pngAt(size) {
  const canvas = createCanvas(size, size);
  const ctx = canvas.getContext('2d');
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';

  // Inset slightly on larger icons so the subtle border never clips at the canvas edge
  const borderWidth = size >= 48 ? Math.max(1, size * 0.014) : 1;
  const inset = borderWidth / 2;
  const cardSize = size - inset * 2;
  const radius = cardSize * 0.22;

  drawRoundedRectPath(ctx, inset, inset, cardSize, cardSize, radius);
  ctx.fillStyle = '#ffffff';
  ctx.fill();
  ctx.lineWidth = borderWidth;
  ctx.strokeStyle = 'rgba(73, 54, 74, 0.16)';
  ctx.stroke();

  // Clip interior and draw aspect-ratio centered logo with comfortable breathing room
  ctx.save();
  drawRoundedRectPath(ctx, inset, inset, cardSize, cardSize, radius);
  ctx.clip();

  const pad = size * 0.12;
  const maxW = size - pad * 2;
  const maxH = size - pad * 2;
  const scale = Math.min(maxW / img.width, maxH / img.height);
  const drawW = img.width * scale;
  const drawH = img.height * scale;
  const drawX = (size - drawW) / 2;
  const drawY = (size - drawH) / 2;
  ctx.drawImage(img, drawX, drawY, drawW, drawH);
  ctx.restore();

  return canvas.encode('png');
}

const images = [];
for (const size of SIZES) images.push({ size, data: await pngAt(size) });

// ICO = 6-byte header + 16-byte directory entry per image + PNG payloads.
const header = Buffer.alloc(6);
header.writeUInt16LE(0, 0); // reserved
header.writeUInt16LE(1, 2); // type: icon
header.writeUInt16LE(images.length, 4);
const dir = Buffer.alloc(16 * images.length);
let offset = 6 + dir.length;
images.forEach(({ size, data }, i) => {
  const e = i * 16;
  dir.writeUInt8(size >= 256 ? 0 : size, e); // width (0 means 256)
  dir.writeUInt8(size >= 256 ? 0 : size, e + 1); // height
  dir.writeUInt8(0, e + 2); // palette colours
  dir.writeUInt8(0, e + 3); // reserved
  dir.writeUInt16LE(1, e + 4); // colour planes
  dir.writeUInt16LE(32, e + 6); // bits per pixel
  dir.writeUInt32LE(data.length, e + 8);
  dir.writeUInt32LE(offset, e + 12);
  offset += data.length;
});
fs.mkdirSync(path.dirname(outIco), { recursive: true });
fs.writeFileSync(outIco, Buffer.concat([header, dir, ...images.map((x) => x.data)]));
fs.writeFileSync(outPng, await pngAt(512));

// Dark theme favicon (256x256 rounded white card with centered logo)
const darkFaviconOut = path.resolve('client/public/favicon-dark.png');
fs.writeFileSync(darkFaviconOut, await pngAt(256));

console.log(`Wrote ${path.relative(process.cwd(), outIco)} (${SIZES.join(', ')} px), ${path.relative(process.cwd(), outPng)}, and ${path.relative(process.cwd(), darkFaviconOut)} from ${path.relative(process.cwd(), src)}`);
