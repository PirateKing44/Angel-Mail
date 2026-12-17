#!/usr/bin/env node
// Sterling Mail's app icon: the winged envelope from the busy animation (components/Busy.tsx), drawn
// still. This file is the source: it writes the SVGs in icons/ and every size the apps use from them.
//
//   node icons/build.mjs            (needs rsvg-convert from `brew install librsvg`, and iconutil)
//
// Writes: desktop/icon.icns + icon.png (Mac app and its Dock icon), the iPhone AppIcon,
// app/favicon.ico, app/icon.svg, app/apple-icon.png, public/icon-192.png, icon-512.png,
// apple-touch-icon.png (manifest), and docs/screenshots/app-icon/variations.png.

import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const at = (p) => join(root, p);

// Colours: Sterling green on cream, the busy envelope's gold.
const GREEN = "#004D2B";
const CREAM = "#FDFBF7";
const GOLD = "#B8901C";
const WING = "#F3E4B4";
const CHEEK = "#E9B9A4";

// Each look names what fills what. "animation" is the busy envelope's own colours.
const LOOKS = {
  animation: { plate: CREAM, env: "#FFFFFF", line: GREEN, wing: WING, wingLine: GREEN, seal: GOLD, face: GREEN, cheek: CHEEK },
  green: { plate: GREEN, env: CREAM, line: CREAM, flap: GREEN, wing: WING, wingLine: CREAM, seal: GOLD, face: GREEN, cheek: CHEEK },
  solid: { plate: CREAM, env: GREEN, line: GREEN, flap: CREAM, wing: WING, wingLine: GREEN, seal: "#D9B347", face: CREAM, cheek: "#6E9C7F" },
};

// The envelope in the busy animation's 64-unit box. `bold` is the 16–32 px cut: heavier lines, no face.
function envelope(look, bold = false) {
  const c = LOOKS[look];
  const w = bold ? 3.4 : 2.6;
  const wings = [
    "M15.5 28.5 C 12 23.5, 7 20.5, 2.5 21.5 C 2.5 24.5, 3.5 26.5, 5.5 27.6 C 4.6 29.6, 5.6 31, 8.4 31.6 C 8 33.4, 9.8 34.8, 15.5 35.2 Z",
    "M48.5 28.5 C 52 23.5, 57 20.5, 61.5 21.5 C 61.5 24.5, 60.5 26.5, 58.5 27.6 C 59.4 29.6, 58.4 31, 55.6 31.6 C 56 33.4, 54.2 34.8, 48.5 35.2 Z",
  ];
  const face = bold
    ? ""
    : `<circle cx="25.5" cy="38.5" r="1.9" fill="${c.face}"/><circle cx="38.5" cy="38.5" r="1.9" fill="${c.face}"/>` +
      `<path d="M29.6 41.2 q 2.4 2.2 4.8 0" fill="none" stroke="${c.face}" stroke-width="1.6" stroke-linecap="round"/>` +
      `<circle cx="22.4" cy="41.6" r="1.7" fill="${c.cheek}" opacity="0.8"/><circle cx="41.6" cy="41.6" r="1.7" fill="${c.cheek}" opacity="0.8"/>`;
  // The bold cut's heart is a little bigger so it still reads as gold at 16 px.
  const seal = bold
    ? `<path d="M32 35.4 c-3.4-2.4-5.2-4.1-5.2-6 a2.6 2.6 0 0 1 5.2-0.7 a2.6 2.6 0 0 1 5.2 0.7 c0 1.9-1.8 3.6-5.2 6 z" fill="${c.seal}"/>`
    : `<path d="M32 33.6 c-2.4-1.7-3.7-2.9-3.7-4.3 a1.85 1.85 0 0 1 3.7-0.5 a1.85 1.85 0 0 1 3.7 0.5 c0 1.4-1.3 2.6-3.7 4.3 z" fill="${c.seal}"/>`;
  // The bold cut folds the wings in a little (scaled about their roots) so the envelope can be bigger.
  const fold = (i) => (bold ? ` transform="translate(${i ? 48.5 : 15.5} 32) scale(0.7) translate(${i ? -48.5 : -15.5} -32)"` : "");
  return (
    wings.map((d, i) => `<path d="${d}"${fold(i)} fill="${c.wing}" stroke="${c.wingLine}" stroke-width="${bold ? 3.4 : 2}" stroke-linejoin="round"/>`).join("") +
    `<rect x="14.5" y="22" width="35" height="24" rx="5" fill="${c.env}" stroke="${c.line}" stroke-width="${w}"/>` +
    `<path d="M16.5 24.5 Q 32 37 47.5 24.5" fill="none" stroke="${c.flap ?? c.line}" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round"/>` +
    seal +
    face
  );
}

// The drawing spans x 1.5–62.5 and y 20.5–47.3 with its lines; this is its middle.
const MID_X = 32;
const MID_Y = 33.9;
const place = (cx, cy, scale) => `translate(${cx} ${cy}) scale(${scale}) translate(${-MID_X} ${-MID_Y})`;
const svg = (size, body) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" width="${size}" height="${size}">${body}</svg>\n`;

// macOS: the 824 pt rounded square on the 1024 grid, a 100 pt margin, Apple's soft shadow below it.
function mac(look) {
  const c = LOOKS[look];
  const edge = c.plate === CREAM ? `<rect x="100.5" y="100.5" width="823" height="823" rx="185" fill="none" stroke="#000" stroke-opacity="0.08"/>` : "";
  return svg(
    1024,
    `<defs><filter id="s" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur in="SourceAlpha" stdDeviation="14"/><feOffset dy="10"/><feComponentTransfer><feFuncA type="linear" slope="0.3"/></feComponentTransfer><feMerge><feMergeNode/><feMergeNode in="SourceGraphic"/></feMerge></filter></defs>` +
      `<rect x="100" y="100" width="824" height="824" rx="185.4" fill="${c.plate}" filter="url(#s)"/>${edge}` +
      `<g transform="${place(512, 522, 10.4)}">${envelope(look)}</g>`,
  );
}

// iOS: a full square, no transparency; the system rounds the corners.
const ios = (look) => svg(1024, `<rect width="1024" height="1024" fill="${LOOKS[look].plate}"/><g transform="${place(512, 522, 11.6)}">${envelope(look)}</g>`);

// Browser tabs (16–48 px): rounded square to the edge, the bold cut (about 53 units wide) as large as it fits.
const small = (look) => svg(64, `<rect width="64" height="64" rx="14" fill="${LOOKS[look].plate}"/><g transform="${place(32, 33, 1.14)}">${envelope(look, true)}</g>`);

function render(svgPath, size, out) {
  execFileSync("rsvg-convert", ["-w", String(size), "-h", String(size), "-o", out, svgPath]);
}

// An .ico is a directory of PNGs; browsers and Windows read PNG entries directly.
function ico(pngs, out) {
  const head = Buffer.alloc(6 + 16 * pngs.length);
  head.writeUInt16LE(1, 2);
  head.writeUInt16LE(pngs.length, 4);
  let offset = head.length;
  pngs.forEach(({ size, data }, i) => {
    const e = 6 + 16 * i;
    head.writeUInt8(size >= 256 ? 0 : size, e);
    head.writeUInt8(size >= 256 ? 0 : size, e + 1);
    head.writeUInt16LE(1, e + 4);
    head.writeUInt16LE(32, e + 6);
    head.writeUInt32LE(data.length, e + 8);
    head.writeUInt32LE(offset, e + 12);
    offset += data.length;
  });
  writeFileSync(out, Buffer.concat([head, ...pngs.map((p) => p.data)]));
}

const DEFAULT = "animation";
const tmp = mkdtempSync(join(tmpdir(), "sm-icon-"));
try {
  // Sources, kept in the repo.
  mkdirSync(at("icons/variations"), { recursive: true });
  writeFileSync(at("icons/mac.svg"), mac(DEFAULT));
  writeFileSync(at("icons/ios.svg"), ios(DEFAULT));
  writeFileSync(at("icons/small.svg"), small(DEFAULT));
  for (const look of Object.keys(LOOKS)) {
    writeFileSync(at(`icons/variations/${look}-mac.svg`), mac(look));
    writeFileSync(at(`icons/variations/${look}-ios.svg`), ios(look));
    writeFileSync(at(`icons/variations/${look}-small.svg`), small(look));
  }

  // Mac app: .icns for the bundle (Finder, Dock), icon.png for `npm start`'s Dock.
  const set = join(tmp, "icon.iconset");
  mkdirSync(set);
  for (const pt of [16, 32, 128, 256, 512]) {
    render(at("icons/mac.svg"), pt, join(set, `icon_${pt}x${pt}.png`));
    render(at("icons/mac.svg"), pt * 2, join(set, `icon_${pt}x${pt}@2x.png`));
  }
  execFileSync("iconutil", ["-c", "icns", set, "-o", at("desktop/icon.icns")]);
  render(at("icons/mac.svg"), 512, at("desktop/icon.png"));

  // iPhone app.
  render(at("icons/ios.svg"), 1024, at("ios/SterlingMail/Assets.xcassets/AppIcon.appiconset/icon-1024.png"));

  // Web: Next.js file icons (favicon.ico, icon.svg, apple-icon.png) and the manifest's PNGs.
  ico(
    [16, 32, 48].map((size) => {
      const out = join(tmp, `fav-${size}.png`);
      render(at("icons/small.svg"), size, out);
      return { size, data: readFileSync(out) };
    }),
    at("app/favicon.ico"),
  );
  writeFileSync(at("app/icon.svg"), small(DEFAULT));
  render(at("icons/ios.svg"), 180, at("app/apple-icon.png"));
  render(at("icons/ios.svg"), 180, at("public/apple-touch-icon.png"));
  render(at("icons/ios.svg"), 192, at("public/icon-192.png"));
  render(at("icons/ios.svg"), 512, at("public/icon-512.png"));

  // The variations side by side: Mac, iPhone, and the tab icon at 64, 32 and 16 px.
  const looks = Object.keys(LOOKS);
  const W = 1320;
  const H = 440 * looks.length;
  const cells = looks
    .map((look, row) => {
      const y = row * 440 + 40;
      const tabs = [64, 32, 16]
        .map((s, i) => `<image x="${1000 + i * 100}" y="${y + 180 - s / 2}" width="${s}" height="${s}" href="data:image/svg+xml;base64,${Buffer.from(small(look)).toString("base64")}"/>`)
        .join("");
      return (
        `<text x="40" y="${y + 10}" font-family="Helvetica" font-size="28" fill="${GREEN}">${look}${look === DEFAULT ? " (default)" : ""}</text>` +
        `<image x="20" y="${y + 30}" width="360" height="360" href="data:image/svg+xml;base64,${Buffer.from(mac(look)).toString("base64")}"/>` +
        `<image x="460" y="${y + 50}" width="320" height="320" clip-path="url(#ios)" href="data:image/svg+xml;base64,${Buffer.from(ios(look)).toString("base64")}"/>` +
        tabs
      );
    })
    .join("");
  const sheet = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}"><defs><clipPath id="ios" clipPathUnits="objectBoundingBox"><rect width="1" height="1" rx="0.225"/></clipPath></defs><rect width="${W}" height="${H}" fill="#EDEAE3"/>${cells}</svg>`;
  mkdirSync(at("docs/screenshots/app-icon"), { recursive: true });
  writeFileSync(join(tmp, "sheet.svg"), sheet);
  execFileSync("rsvg-convert", ["-o", at("docs/screenshots/app-icon/variations.png"), join(tmp, "sheet.svg")]);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
console.log("icons written");
