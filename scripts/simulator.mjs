// Runs the iPhone app in simulators on a Mac: loads, plays the phone's own files, carries on while hidden, and catches the queue up.
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
const [app, shots] = process.argv.slice(2), base = "http://localhost:8787", wait = (ms) => new Promise((r) => setTimeout(r, ms));
const sim = (...a) => execFileSync("xcrun", ["simctl", ...a], { encoding: "utf8", timeout: 240_000, env: { ...process.env, ...extra } }).trim();
let extra = {}, bad = 0; mkdirSync(shots, { recursive: true });
const ok = (n, v, x = "") => { console.log(v ? "PASS" : "FAIL", n, x); if (!v) bad++; };
const until = async (f, s = 25) => { for (let i = 0; i < s * 4; i++) { if (f()) return true; await wait(250); } return false; };
const tone = (hz, sec) => { const n = 22050 * sec, b = Buffer.alloc(44 + n * 2); b.write("RIFF"); b.writeUInt32LE(36 + n * 2, 4); b.write("WAVEfmt ", 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(22050, 24); b.writeUInt32LE(44100, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write("data", 36); b.writeUInt32LE(n * 2, 40); for (let i = 0; i < n; i++) b.writeInt16LE(2500 * Math.sin((2 * Math.PI * hz * i) / 22050), 44 + i * 2); return b; };

const types = JSON.parse(sim("list", "devicetypes", "-j")).devicetypes.filter((d) => /iPhone/.test(d.name)), runtime = JSON.parse(sim("list", "runtimes", "-j")).runtimes.filter((r) => r.isAvailable && r.platform === "iOS").pop();
console.log("types:", types.slice(-10).map((t) => t.name).join(", "), "| runtime:", runtime.name);
const duo = types.find((t) => /Duo/.test(t.name)), plain = types.filter((t) => /iPhone \d+ Pro$/.test(t.name)).pop();
ok("an iPhone Duo simulator exists", !!duo);

async function run(type) {
  const tag = type.name.replace(/\W+/g, "-"), id = sim("create", "Saaj " + type.name, type.identifier, runtime.identifier);
  sim("boot", id); sim("bootstatus", id, "-b"); sim("install", id, app);
  const docs = sim("get_app_container", id, "app.saaj", "data") + "/Documents"; mkdirSync(docs, { recursive: true });
  for (const [i, n] of ["Alpha", "Bravo", "Charlie", "Delta"].entries()) writeFileSync(`${docs}/${n}.wav`, tone(220 + i * 60, 16));
  const post = async (p, body, t) => (await fetch(base + "/api" + p, { method: body ? "POST" : "GET", headers: { "content-type": "application/json", origin: base, ...(t ? { authorization: "Bearer " + t } : {}) }, body: body && JSON.stringify(body) })).json();
  const { token } = await post("/register", { email: `${tag}-${Date.now()}@example.test`, password: crypto.randomUUID() });
  extra = { SIMCTL_CHILD_SAAJ_TEST_TOKEN: token }; sim("launch", id, "app.saaj"); extra = {};
  let s = { devices: [] }; const ws = new WebSocket("ws://localhost:8787/api/ws", ["saaj", token]); ws.onmessage = (e) => { if (e.data !== "pong") s = JSON.parse(e.data); }; await new Promise((r) => (ws.onopen = r));
  const send = (m) => ws.send(JSON.stringify(m)), cur = () => s.state?.queue[s.state.index]?.title, phone = () => s.devices.find((d) => d.kind === "iphone");
  ok(`${tag}: app opens and joins the account`, await until(() => phone(), 60), JSON.stringify(s.devices));
  let mine = []; for (let i = 0; i < 40 && mine.length < 4; i++) { await wait(500); mine = []; for (const n of ["Alpha", "Bravo", "Charlie", "Delta"]) mine.push(...((await post("/search?q=" + n, null, token)).tracks ?? []).filter((t) => t.source === "me")); }
  ok(`${tag}: finds the phone's music`, mine.length === 4, mine.map((t) => t.title).join());
  if (phone() && mine.length) {
    send({ type: "transfer", deviceId: phone().id }); send({ type: "set", tracks: mine, index: 0 });
    ok(`${tag}: another device starts music on it`, await until(() => s.state.playing && !s.state.waiting && s.state.positionMs >= 0 && cur() === "Alpha", 20), JSON.stringify({ t: cur(), w: s.state.waiting, ms: s.state.positionMs })); await wait(3000);
    sim("io", id, "screenshot", `${shots}/${tag}-playing.png`);
    sim("launch", id, "com.apple.Preferences"); console.log("   hidden while playing", cur()); await wait(24000); sim("io", id, "screenshot", `${shots}/${tag}-hidden.png`);
    sim("launch", id, "app.saaj"); await wait(6000);
    const at = s.state.positionMs + (s.state.playing ? s.now ? Date.now() - s.state.at : 0 : 0);
    ok(`${tag}: played on while hidden, then caught up`, s.state.playing && !s.state.waiting && ["Bravo", "Charlie"].includes(cur()), JSON.stringify({ t: cur(), playing: s.state.playing, waiting: s.state.waiting, ms: Math.round(at), at: s.state.activeId === phone()?.id }));
    send({ type: "pause" }); await wait(1500); ok(`${tag}: pause from another device`, !s.state.playing); sim("io", id, "screenshot", `${shots}/${tag}-back.png`);
  } else sim("io", id, "screenshot", `${shots}/${tag}-stuck.png`);
  ws.close();
  try { writeFileSync(`${shots}/${tag}.log`, execFileSync("xcrun", ["simctl", "spawn", id, "log", "show", "--last", "3m", "--style", "compact", "--predicate", 'process == "Saaj" AND messageType >= 16'], { maxBuffer: 5e7 })); } catch { /* log is only a help */ }
  sim("shutdown", id);
}
for (const t of [duo, plain].filter(Boolean)) await run(t).catch((e) => ok(t.name, false, e.message.slice(0, 400)));
process.exit(bad ? 1 : 0);
