// Rebuilds the Saaj mark as a vector: five tapered strings, symmetric under a half turn. Writes the app icon and the bare mark.
import { writeFileSync } from "node:fs";
const C = [167, 164.5], L = [96, 108, 120.3, 133, 145.5], A = [52, 40, 29, 18, 11], B = [6, 10, 6, 7, 8], FULL = 4.8;
const flip = ([x, y, w]) => [2 * C[0] - x, 2 * C[1] - y, w];
function half(k) { // tail (or merge point) -> left side -> centre
  const r = k ? 173.2 - L[k] : 65.2, blend = (a) => { const v = Math.min(1, (a - Math.PI / 2) / (Math.PI * 0.42)); return 173.2 - (173.2 - 65.2 - L[0]) * v * v * (3 - 2 * v); }, // the outermost string leaves its neighbour gradually
     from = k ? 0 : Math.PI / 2, p = [];
  for (let i = 0; i <= 48; i++) { const a = from + ((Math.PI - from) * i) / 48, t = 1 - a / Math.PI; p.push([(k ? 173.2 : blend(a)) + r * Math.cos(a), 119 - r * Math.sin(a), k ? 0.8 + (FULL - 0.8) * (1 - t ** 2.2) : FULL]); }
  const q = [[L[k], 119], [L[k], 119 + A[k]], [168 - B[k], C[1] + 13.5 * (2 - k) - B[k] / 2], [C[0], C[1] + 13.5 * (2 - k)]];
  for (let i = 1; i <= 30; i++) { const t = i / 30, u = 1 - t, f = (d) => u ** 3 * q[0][d] + 3 * u * u * t * q[1][d] + 3 * u * t * t * q[2][d] + t ** 3 * q[3][d]; p.push([f(0), f(1), FULL]); }
  return p;
}
const n = (v) => v.toFixed(1);
const paths = [0, 1, 2, 3, 4].map((k) => {
  const p = [...half(k), ...half(4 - k).map(flip).reverse().slice(1)], l = [], r = [];
  p.forEach(([x, y, w], i) => { const a = p[Math.max(0, i - 1)], b = p[Math.min(p.length - 1, i + 1)], h = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1, nx = (-(b[1] - a[1]) / h) * (w / 2), ny = ((b[0] - a[0]) / h) * (w / 2); l.push(`${n(x + nx)} ${n(y + ny)}`); r.push(`${n(x - nx)} ${n(y - ny)}`); });
  return `M${l.join("L")}L${r.reverse().join("L")}Z`;
}).join("");
const svg = (box, bg) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${box}"><linearGradient id="s" gradientUnits="userSpaceOnUse" x1="100" y1="75" x2="235" y2="250"><stop stop-color="#fdb45a"/><stop offset=".3" stop-color="#f08a5f"/><stop offset=".5" stop-color="#c86478"/><stop offset=".72" stop-color="#765bad"/><stop offset="1" stop-color="#2f60ea"/></linearGradient>${bg}<path fill="url(#s)" d="${paths}"/></svg>\n`;
const pub = new URL("../src/web/public/", import.meta.url);
writeFileSync(new URL("icon.svg", pub), svg("10 7.5 314 314", '<path fill="#0a0c19" d="M10 7.500h314v314H10z"/>'));
writeFileSync(new URL("mark.svg", pub), svg("47 44.5 240 240", ""));
// Android: the same mark as an adaptive-icon foreground and a one-colour version.
import { mkdirSync } from "node:fs";
const res = new URL("../android/app/src/main/res/drawable/", import.meta.url); mkdirSync(res, { recursive: true });
const vec = (fill, attrs = 'android:width="108dp" android:height="108dp"', box = 420) => `<vector xmlns:android="http://schemas.android.com/apk/res/android" xmlns:aapt="http://schemas.android.com/aapt" ${attrs} android:viewportWidth="${box}" android:viewportHeight="${box}"><group android:translateX="${box / 2 - 167}" android:translateY="${box / 2 - 164.5}"><path android:pathData="${paths}"${fill}</group></vector>\n`;
writeFileSync(new URL("ic_foreground.xml", res), vec('><aapt:attr name="android:fillColor"><gradient android:type="linear" android:startX="100" android:startY="75" android:endX="235" android:endY="250"><item android:offset="0" android:color="#fdb45a"/><item android:offset="0.3" android:color="#f08a5f"/><item android:offset="0.5" android:color="#c86478"/><item android:offset="0.72" android:color="#765bad"/><item android:offset="1" android:color="#2f60ea"/></gradient></aapt:attr></path>'));
writeFileSync(new URL("ic_mark.xml", res), vec(' android:fillColor="#ffffff"/>', 'android:width="24dp" android:height="24dp"', 250));
