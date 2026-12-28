// End-to-end check against a running server: node scripts/smoke.mjs [url]
const base = process.argv[2] ?? "http://localhost:8787";
let failed = 0;
const ok = (n, v, extra = "") => { console.log(v ? "pass" : "FAIL", n, extra); if (!v) failed++; };
const call = async (p, data, token, method) => { const r = await fetch(base + "/api" + p, { method: method ?? (data ? "POST" : "GET"), headers: { "content-type": "application/json", ...(token ? { authorization: "Bearer " + token } : {}) }, body: data && JSON.stringify(data) }); return { s: r.status, j: await r.json() }; };
const device = (token, name) => new Promise((res, rej) => {
  const ws = new WebSocket(base.replace("http", "ws") + "/api/ws", ["saaj", token]), d = { ws, last: null, send: (m) => ws.send(JSON.stringify(m)), until: async (f, ms = 4000) => { const t = Date.now(); while (Date.now() - t < ms) { if (d.last && f(d.last)) return true; await new Promise((r) => setTimeout(r, 15)); } return false; } };
  ws.onopen = () => d.send({ type: "hello", device: { id: name, name, kind: "web" } }); ws.onerror = () => rej(new Error("socket refused"));
  ws.onmessage = (e) => { d.last = JSON.parse(e.data); res(d); };
});
const email = `test-${Date.now()}@saaj.test`, password = crypto.randomUUID();
const a = await call("/register", { email, password }); ok("register", a.s === 200);
ok("same email refused", (await call("/register", { email, password })).s === 409);
ok("wrong password refused", (await call("/login", { email, password: "nope" })).s === 401);
ok("sign in", (await call("/login", { email, password })).s === 200);
ok("no token refused", (await call("/home")).s === 401);
const { code } = (await call("/link/create", {}, a.j.token)).j, b = await call("/link/claim", { code });
ok("link code signs in", b.s === 200 && b.j.email === email); ok("link code works once", (await call("/link/claim", { code })).s === 400);
const home = await call("/home", undefined, a.j.token); ok("home has a mix", home.j.shelves?.[0]?.tracks.length > 5, home.j.shelves?.map((s) => `${s.title}:${s.tracks.length}`).join(" | "));
const find = await call("/search?q=numb", undefined, a.j.token); ok("search", find.j.tracks[0]?.title === "Numb");
for (const u of ["https://youtu.be/dQw4w9WgXcQ", "https://soundcloud.com/forss/flickermood"]) { const r = await call("/search?q=" + encodeURIComponent(u), undefined, a.j.token); ok("pasted link", r.j.tracks?.length === 1, r.j.tracks?.[0]?.title); }
const phone = await device(a.j.token, "phone"), pc = await device(b.j.token, "pc"), tracks = home.j.shelves[0].tracks;
ok("devices see each other", await phone.until((m) => m.devices.length === 2));
phone.send({ type: "set", tracks, index: 0 }); ok("queue reaches pc", await pc.until((m) => m.state.queue.length === tracks.length && m.state.activeId === "phone"));
const t0 = performance.now(); pc.send({ type: "pause" }); ok("pc pauses phone", await phone.until((m) => !m.state.playing), `${Math.round(performance.now() - t0)} ms locally`);
pc.send({ type: "transfer", deviceId: "pc" }); ok("music moves to pc", await phone.until((m) => m.state.activeId === "pc"));
pc.send({ type: "play" }); await phone.until((m) => m.state.playing); pc.ws.close();
ok("short drop keeps playing", await phone.until((m) => m.devices.length === 1) && phone.last.state.playing);
// The 20 s grace period runs while the remaining checks do.
const longDrop = phone.until((m) => !m.state.playing && m.state.activeId === null, 26000);
let refused = false; try { await device("0".repeat(64), "x"); } catch { refused = true; } ok("bad token gets no socket", refused);
const file = { key: "k1", title: "Garage demo", artist: "Us", durationMs: 200000, genre: "Rock" }, own = await call("/mine", { files: [file, { ...file, key: "k2", title: "Second demo" }] }, a.j.token);
ok("own files get private ids", own.j.tracks?.length === 2 && /^me:[0-9a-f]{32}$/.test(own.j.tracks[0].id));
const other = await call("/register", { email: "o" + email, password }), myId = own.j.tracks[0].id;
ok("owner can search own files", (await call("/search?q=garage", undefined, a.j.token)).j.tracks.some((t) => t.id === myId));
ok("others cannot find them", !(await call("/search?q=garage", undefined, other.j.token)).j.tracks.some((t) => t.source === "me") && (await call("/radio?seed=" + myId, undefined, other.j.token)).j.tracks.length === 0 && !(await call("/home", undefined, other.j.token)).j.shelves.some((s) => s.tracks.some((t) => t.source === "me")));
const bg = await call(`/radio?seed=${myId}&mine=1`, undefined, a.j.token); ok("background mix is own files only", bg.j.tracks.length === 1 && bg.j.tracks[0].source === "me");
const rock = find.j.tracks[0]; for (let i = 0; i < 3; i++) await call("/plays", { trackId: rock.id, listenedMs: 180000, durationMs: 187000 }, a.j.token);
await call("/likes", { trackId: "yt:eVTXPUF4Oz4", value: 1 }, a.j.token); await call("/likes", { trackId: "yt:DyDfgMOUjCI", value: -1 }, a.j.token);
const radio = await call("/radio?seed=" + rock.id, undefined, a.j.token); ok("mix from a rock song", radio.j.tracks.length > 5); radio.j.tracks.slice(0, 7).forEach((t) => console.log("    ", t.artist, "-", t.title, "·", t.why));
ok("disliked song never appears", !radio.j.tracks.some((t) => t.id === "yt:DyDfgMOUjCI"));
const again = await call("/link/create", {}, a.j.token); console.log("BROWSER_CODE", again.j.code);
await call("/logout", {}, b.j.token); ok("signed-out token refused", (await call("/home", undefined, b.j.token)).s === 401);
ok("long drop pauses", await longDrop);
phone.ws.close();
{
  const c = await call("/register", { email: "r" + email, password }), old = await device(c.j.token, "old"), fresh = await device(c.j.token, "new");
  old.send({ type: "set", tracks, index: 0 }); await fresh.until((m) => m.state.activeId === "old");
  fresh.send({ type: "set", tracks, index: 1 }); await fresh.until((m) => m.state.index === 1); old.ws.close();
  ok("a song picked while an old window closes plays in the new one", await fresh.until((m) => m.state.activeId === "new" && m.state.playing && m.state.index === 1)); fresh.ws.close();
}
console.log(failed ? `${failed} failed` : "all passed"); process.exit(failed ? 1 : 0);
