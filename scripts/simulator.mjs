// Runs the iPhone app in simulators on a Mac: loads, plays the phone's own files, carries on while hidden, and catches the queue up.
import { execFileSync } from "node:child_process";
import { loadavg } from "node:os";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
const [app, shots, only = ""] = process.argv.slice(2), base = "http://localhost:8787", wait = (ms) => new Promise((r) => setTimeout(r, ms));
const sim = (...a) => execFileSync("xcrun", ["simctl", ...a], { encoding: "utf8", timeout: slow, env: { ...process.env, ...extra } }).trim();
let extra = {}, bad = 0, slow = 240_000; mkdirSync(shots, { recursive: true });
// Each result is also saved on the commit at once: GitHub throws the log away when one of these Macs hangs.
const { GH_TOKEN, GITHUB_REPOSITORY, GITHUB_SHA } = process.env, saved = [];
const ok = (n, v, x = "") => {
  console.log(v ? "PASS" : "FAIL", n, x); if (!v) bad++;
  if (GH_TOKEN) saved.push(fetch(`https://api.github.com/repos/${GITHUB_REPOSITORY}/statuses/${GITHUB_SHA}`, { method: "POST", headers: { authorization: `Bearer ${GH_TOKEN}`, accept: "application/vnd.github+json" }, body: JSON.stringify({ state: v ? "success" : "failure", context: n.slice(0, 200), description: String(x).slice(0, 139) }) }).catch(() => {}));
};
const until = async (f, s = 25) => { for (let i = 0; i < s * 4; i++) { if (f()) return true; await wait(250); } return false; };
const NAMES = ["Alpha", "Bravo", "Charlie", "Delta", "Echo", "Foxtrot", "Golf"];
const tone = (hz, sec) => { const n = 22050 * sec, b = Buffer.alloc(44 + n * 2); b.write("RIFF"); b.writeUInt32LE(36 + n * 2, 4); b.write("WAVEfmt ", 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(22050, 24); b.writeUInt32LE(44100, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write("data", 36); b.writeUInt32LE(n * 2, 40); for (let i = 0; i < n; i++) b.writeInt16LE(2500 * Math.sin((2 * Math.PI * hz * i) / 22050), 44 + i * 2); return b; };

const types = JSON.parse(sim("list", "devicetypes", "-j")).devicetypes.filter((d) => /iPhone/.test(d.name)), runtimes = JSON.parse(sim("list", "runtimes", "-j")).runtimes.filter((r) => r.isAvailable && r.platform === "iOS");
const runs = (t) => (t && t === plain ? base27 : null) ?? runtimes.filter((r) => r.supportedDeviceTypes.some((d) => d.identifier === t?.identifier)).pop();
// GitHub's Xcode 27 Macs are overloaded by iOS 27 simulators (actions/runner-images#15609), so the ordinary iPhone uses the oldest iOS installed.
const old = runtimes.filter((r) => parseInt(r.version) >= 18).sort((a, b) => a.version.localeCompare(b.version, undefined, { numeric: true })), duo = types.find((t) => /Duo/.test(t.name)), can = (r) => types.filter((t) => /iPhone \d+ Pro$/.test(t.name) && r.supportedDeviceTypes.some((d) => d.identifier === t.identifier)).pop();
const base27 = old.find(can), plain = base27 && can(base27);
console.log("iOS versions here:", runtimes.map((r) => r.version).join()); console.log("testing:", duo?.name, runs(duo)?.name, "|", plain?.name, runs(plain)?.name);
/** The Duo has two screens, and simctl wants each one named. */
const shoot = (id, name) => {
  try { sim("io", id, "screenshot", `${process.cwd()}/${shots}/${name}.png`); }
  catch (e) { for (const d of new Set([...String(e.stderr ?? e.message).matchAll(/--display=(\d+)/g)].map((m) => m[1]))) try { sim("io", id, "screenshot", "--display=" + d, `${process.cwd()}/${shots}/${name}-screen${d}.png`); } catch { /* that screen is off */ } }
};
if (only !== "Pro") ok("an iPhone Duo simulator exists", !!duo);

/** Says whether the app is running, and keeps any crash report. */
const REPORTS = homedir() + "/Library/Logs/DiagnosticReports", startedAt = Date.now();
const health = (id, tag) => {
  let up = "?"; try { up = sim("spawn", id, "launchctl", "list").split("\n").filter((l) => l.includes("app.saaj")).join(" ") || "not running"; } catch (e) { up = e.message.slice(0, 200); }
  const crashes = existsSync(REPORTS) ? readdirSync(REPORTS).filter((f) => /^Saaj.*\.ips$/.test(f) && statSync(`${REPORTS}/${f}`).mtimeMs > startedAt) : [];
  console.log("   app:", up, "| crash reports:", crashes.length);
  for (const f of crashes) { cpSync(`${REPORTS}/${f}`, `${shots}/${tag}-${f}`); try { const j = JSON.parse(readFileSync(`${REPORTS}/${f}`, "utf8").replace(/^.*\n/, "")); console.log("   crash:", JSON.stringify(j.exception), JSON.stringify(j.asi), (j.threads.find((t) => t.triggered)?.frames ?? []).slice(0, 14).map((x) => x.symbol).join(" < ")); } catch (e) { console.log("   unreadable", e.message); } }
  return crashes.length;
};

async function run(type) {
  const tag = type.name.replace(/\W+/g, "-"), id = sim("create", "Saaj " + type.name, type.identifier, runs(type).identifier);
  // A shared Mac can take many minutes to start a phone for the first time, and now and then one never finishes.
  const start = () => { slow = 420_000; try { sim("bootstatus", id, "-b"); } finally { slow = 240_000; } };
  try { start(); } catch { console.log("   starting", type.name, "again"); try { sim("shutdown", id); } catch { /* was not up */ } start(); }
  // Let the phone settle, or everything after this is measured on a frozen Mac.
  for (let i = 0; i < 30 && loadavg()[0] > 25; i++) { if (i % 4 === 0) console.log("   load", Math.round(loadavg()[0])); await wait(15000); }
  sim("install", id, app);
  const docs = sim("get_app_container", id, "app.saaj", "data") + "/Documents"; mkdirSync(docs, { recursive: true });
  for (const [i, n] of NAMES.entries()) writeFileSync(`${docs}/${n}.wav`, tone(220 + i * 60, 16));
  const post = async (p, body, t) => (await fetch(base + "/api" + p, { method: body ? "POST" : "GET", headers: { "content-type": "application/json", origin: base, ...(t ? { authorization: "Bearer " + t } : {}) }, body: body && JSON.stringify(body) })).json();
  const { token } = await post("/register", { email: `${tag}-${Date.now()}@example.test`, password: crypto.randomUUID() });
  const open = () => { extra = { SIMCTL_CHILD_SAAJ_TEST_TOKEN: token }; const pid = sim("launch", id, "app.saaj"); extra = {}; console.log("   launched", pid); };
  open();
  let s = { devices: [] }; let ws; for (let i = 0; i < 10; i++) { ws = new WebSocket("ws://localhost:8787/api/ws", ["saaj", token]); if (await new Promise((r) => { ws.onopen = () => r(true); ws.onerror = ws.onclose = () => r(false); setTimeout(() => r(false), 20000); })) break; await wait(3000); } let trace = null, shown = ""; ws.onmessage = (e) => { if (e.data === "pong") return; s = JSON.parse(e.data); const z = s.state, l = [z.queue[z.index]?.title, z.queue[z.index]?.source, z.playing ? "playing" : "paused", z.waiting ? "waiting" : "", z.activeId?.slice(0, 8), "cue" + z.cue, s.devices.length + " devices"].join(" "); if (trace && l !== shown) trace.push(new Date().toISOString().slice(17, 23) + " " + l); shown = l; };
  const send = (m) => ws.send(JSON.stringify(m)), cur = () => s.state?.queue[s.state.index]?.title, phone = () => s.devices.find((d) => d.kind === "iphone");
  send({ type: "hello", device: { id: "test-pc", name: "Test PC", kind: "windows" } });
  // On an overloaded Mac the first launch can be lost; a crash is never excused.
  let joined = await until(() => phone(), 60); if (!joined) { const crashed = health(id, tag); shoot(id, `${tag}-first`); if (!crashed) { open(); joined = await until(() => phone(), 120); health(id, tag); } }
  ok(`${tag}: app opens and joins the account`, joined, JSON.stringify(s.devices));
  let mine = []; for (let i = 0; i < 40 && mine.length < 7; i++) { await wait(500); mine = []; for (const n of NAMES) mine.push(...((await post("/search?q=" + n, null, token)).tracks ?? []).filter((t) => t.source === "me")); }
  ok(`${tag}: finds the phone's music`, mine.length === 7, mine.map((t) => t.title).join());
  if (phone() && mine.length) {
    send({ type: "transfer", deviceId: phone().id }); send({ type: "set", tracks: Array(12).fill(mine).flat(), index: 0 }); // long enough not to run out on a very slow Mac
   
    const began = Date.now(); ok(`${tag}: another device starts music on it`, await until(() => s.state.playing && !s.state.waiting && s.state.positionMs >= 0 && cur() === "Alpha", 20), JSON.stringify({ t: cur(), w: s.state.waiting, ms: s.state.positionMs })); await wait(3000);
    shoot(id, `${tag}-playing`);
    sim("launch", id, "com.apple.Preferences"); console.log("   hidden while playing", cur()); await wait(24000); shoot(id, `${tag}-hidden`);
    sim("launch", id, "app.saaj");
    // Every song is 16 s, so the music played must match the time that really passed: nothing skipped, stopped or restarted.
    const look = () => { const at = s.state.positionMs + (s.state.playing && !s.state.waiting ? Date.now() - s.state.at : 0); return { played: s.state.index * 16 + at / 1000, passed: (Date.now() - began) / 1000, t: cur(), playing: s.state.playing, waiting: s.state.waiting, ms: Math.round(at) }; };
    // Shared Macs can be slow, so wait for the result instead of guessing how long it takes.
    const caught = await until(() => { const l = look(); return l.playing && !l.waiting && s.state.index > 0 && l.ms < 16500 && Math.abs(l.played - l.passed) < 4; }, 30);
    ok(`${tag}: played on while hidden, then caught up`, caught, JSON.stringify(look()));
    const sent = Date.now(); send({ type: "pause" });
    const stopped = await until(() => !s.state.playing, 15), took = Date.now() - sent; await wait(5000);
    ok(`${tag}: pause from another device, and it stays paused`, stopped && !s.state.playing, took + " ms"); shoot(id, `${tag}-back`);
    // Other devices steer the phone while it is hidden. The account says "paused" at once either way, so what counts is where the phone's own player was when it came back.
    const pos = () => s.state.positionMs + (s.state.playing && !s.state.waiting ? Date.now() - s.state.at : 0);
    send({ type: "set", tracks: Array(12).fill(mine).flat(), index: 0 }); await until(() => s.state.playing && !s.state.waiting && cur() === "Alpha", 30); await wait(3000);
    sim("launch", id, "com.apple.Preferences"); await wait(6000);
    send({ type: "jump", qid: s.state.queue[2].qid }); await until(() => cur() === "Charlie", 5);
    ok(`${tag}: hidden, plays the song another device picks`, await until(() => cur() === "Charlie" && s.state.playing && !s.state.waiting, 15), JSON.stringify({ t: cur(), w: s.state.waiting, ms: Math.round(pos()) }));
    const seen = s.state.index; ok(`${tag}: hidden, tells other devices about the next song`, await until(() => s.state.index > seen && s.state.playing, 40), cur()); await wait(2000);
    send({ type: "pause" }); await until(() => !s.state.playing, 5); const held = { t: cur(), ms: pos() }; await wait(8000);
    ok(`${tag}: hidden, stays paused`, !s.state.playing && cur() === held.t);
    send({ type: "play" }); await wait(3000); send({ type: "pause" }); await until(() => !s.state.playing, 5); const again = { t: cur(), ms: pos() }; await wait(6000);
    sim("launch", id, "app.saaj"); await wait(9000);
    ok(`${tag}: hidden, really stopped when another device paused it`, !s.state.playing && cur() === again.t && Math.abs(pos() - again.ms) < 2500, JSON.stringify({ first: held, again, back: { t: cur(), ms: Math.round(pos()) } })); shoot(id, `${tag}-steered`);
    // YouTube has to stop while it cannot be seen, and the phone's own songs take over. Shared Macs are sometimes refused by YouTube, so that alone is not a failure.
    const online = (await post("/home", null, token)).shelves?.flatMap((x) => x.tracks) ?? [], starts = async (src) => {
      const list = online.filter((t) => t.source === src).slice(0, 5); if (!list.length) return false;
      send({ type: "set", tracks: list, index: 0 });
      const on = await until(() => s.state.playing && !s.state.waiting && s.state.queue[s.state.index]?.source === src, 60);
      if (!on) { console.log("  ", src, "did not start on this Mac", JSON.stringify({ songs: list.length, fails: s.state.fails, playing: s.state.playing })); shoot(id, `${tag}-${src}-none`); }
      return on;
    };
    // SoundCloud follows the same rule, so it can stand in when YouTube refuses this Mac.
    // Three times with the stand-in, since what iOS does to the sound on leaving can vary.
    for (let round = process.env.STANDIN ? 3 : 1; round > 0; round--) {
    const site = (await starts("yt")) ? (process.env.STANDIN ? "Stand-in video " + round : "YouTube") : (await starts("sc")) ? "SoundCloud" : "";
    if (site) {
      await wait(4000); shoot(id, `${tag}-online${round}`); const song = cur(); trace = []; shown = "";
      sim("launch", id, "com.apple.Preferences"); const left = Date.now(); ok(`${tag}: ${site} stops when Saaj is hidden`, await until(() => !s.state.playing || cur() !== song, 30));
      await wait(6000);
      // What the app is doing right now: a frozen app shows the call it is stuck in.
      if (process.env.STANDIN) try { const pid = sim("spawn", id, "launchctl", "list").split("\n").find((l) => l.includes("app.saaj"))?.split(/\s/)[0]; execFileSync("sample", [pid, "2", "-file", `${shots}/${tag}-sample${round}.txt`], { timeout: 60000, stdio: "ignore" }); console.log("   sampled", pid, "after", Math.round((Date.now() - left) / 1000), "s"); } catch (e) { console.log("   no sample", e.message.slice(0, 200)); }
      await wait(14000);
      sim("launch", id, "app.saaj"); 
      // The phone's own songs take over (16 s each), so by now it must be partway through the second one.
      const took = await until(() => s.state.playing && !s.state.waiting && NAMES.includes(cur()), 40), at = s.state.positionMs + Date.now() - s.state.at, away = (Date.now() - left) / 1000, whole = Math.floor(away / 16);
      ok(`${tag}: the phone's own songs carried on after ${site}`, took && Math.min(Math.abs(at / 1000 - (away - whole * 16)), 16 - Math.abs(at / 1000 - (away - whole * 16))) < 6, song + " > " + cur() + " " + Math.round(at) + " ms after " + away.toFixed(1) + " s"); console.log("   trace", JSON.stringify(trace), "now", s.state.playing, cur()); trace = null; await wait(3000); shoot(id, `${tag}-after-online${round}`);
    }
    }
  } else shoot(id, `${tag}-stuck`);
  ws.close();
  try { writeFileSync(`${shots}/${tag}.log`, execFileSync("xcrun", ["simctl", "spawn", id, "log", "show", "--last", process.env.STANDIN ? "9m" : "4m", "--style", "compact", "--predicate", 'process == "Saaj" AND messageType >= 16'], { maxBuffer: 5e7 })); } catch { /* log is only a help */ }
  sim("shutdown", id);
}
for (const t of [duo, plain].filter((t) => t?.name.includes(only))) await run(t).catch((e) => ok(t.name, false, e.message.slice(0, 900)));
await Promise.all(saved);
process.exit(bad ? 1 : 0);
