import { Hono } from "hono";
import type { Track } from "../shared/player";
import { allow, createSession, hashPassword, randomHex, readSession, same, sha } from "./auth";
import type { Env } from "./env";
import { type Like, type Play, buildProfile, rank } from "./recommend";
import { collect } from "./collect";
import { type Row, hasSc, playlistId, readPlaylist, resolveLink, save, scRelated, ytArtist, ytChart } from "./sources";
import { COLS, type Found, enough, searchHere, searchKey, searchServices } from "./search";
export { PlayerRoom } from "./room";

type User = { id: string; email: string; session: string };
const app = new Hono<{ Bindings: Env; Variables: { user: User } }>();
const out = (r: Row & { why?: string }): Track => ({ id: r.id, source: r.source, title: r.title, artist: r.artist, art: r.art, url: r.url, durationMs: r.duration_ms, ...(r.why ? { why: r.why } : {}) });
const quiet = async (p: Promise<Row[]>) => { try { return await p; } catch (e) { console.warn(String(e)); return []; } };
const body = async (c: any): Promise<any> => (await c.req.json().catch(() => null)) ?? {};
const ip = (c: any) => c.req.header("cf-connecting-ip") ?? "local";

app.onError((e, c) => { console.error(e); return c.json({ error: "Something went wrong on the server. Try again." }, 500); });

/* ---------- accounts ---------- */
app.post("/api/register", async (c) => {
  const b = await body(c), email = String(b.email ?? "").trim().toLowerCase(), pw = String(b.password ?? "");
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 200) return c.json({ error: "Enter a valid email address." }, 400);
  if (pw.length < 10 || pw.length > 200) return c.json({ error: "Use a password of at least 10 characters." }, 400);
  if (!(await allow(c.env, `reg:${ip(c)}`, 10, 3600e3))) return c.json({ error: "Too many tries. Wait an hour, then try again." }, 429);
  const id = crypto.randomUUID(), salt = randomHex(16);
  const r = await c.env.DB.prepare("INSERT OR IGNORE INTO users VALUES (?,?,?,?,?)").bind(id, email, salt, await hashPassword(pw, salt), Date.now()).run();
  if (!r.meta.changes) return c.json({ error: "That email already has an account. Sign in instead." }, 409);
  return c.json({ token: await createSession(c.env, id), email });
});
app.post("/api/login", async (c) => {
  const b = await body(c), email = String(b.email ?? "").trim().toLowerCase(), pw = String(b.password ?? "").slice(0, 200);
  const ok = (await allow(c.env, `in:${ip(c)}`, 30, 900e3)) && (await allow(c.env, `in:${ip(c)}:${email}`, 8, 900e3));
  if (!ok) return c.json({ error: "Too many tries. Wait 15 minutes, then try again." }, 429);
  const u = await c.env.DB.prepare("SELECT id,salt,pw FROM users WHERE email=?").bind(email).first<{ id: string; salt: string; pw: string }>();
  const h = await hashPassword(pw, u?.salt ?? "none");
  if (!u || !same(h, u.pw)) return c.json({ error: "Email or password is wrong." }, 401);
  return c.json({ token: await createSession(c.env, u.id), email });
});
app.post("/api/link/claim", async (c) => {
  if (!(await allow(c.env, `link:${ip(c)}`, 10, 900e3))) return c.json({ error: "Too many tries. Wait 15 minutes, then try again." }, 429);
  const code = String((await body(c)).code ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  const row = await c.env.DB.prepare("DELETE FROM link_codes WHERE hash=? AND expires>? RETURNING user_id").bind(await sha(code), Date.now()).first<{ user_id: string }>();
  if (!row) return c.json({ error: "That code is wrong or has expired. Get a new one on your other device." }, 400);
  const u = await c.env.DB.prepare("SELECT email FROM users WHERE id=?").bind(row.user_id).first<{ email: string }>();
  return c.json({ token: await createSession(c.env, row.user_id), email: u!.email });
});
app.get("/api/ws", async (c) => {
  if (c.req.header("upgrade") !== "websocket") return c.text("Expected a WebSocket", 426);
  // Browsers cannot set headers on a WebSocket, so the token travels as a subprotocol, never in the URL.
  const u = await readSession(c.env, c.req.header("sec-websocket-protocol")?.split(",")[1]?.trim());
  if (!u) return c.text("Sign in first", 401);
  const h = new Headers(c.req.raw.headers); h.set("x-session", u.session);
  return c.env.ROOMS.getByName(u.id).fetch(new Request(c.req.raw, { headers: h }));
});

app.use("/api/*", async (c, next) => {
  const u = await readSession(c.env, c.req.header("authorization")?.replace(/^Bearer /, ""));
  if (!u) return c.json({ error: "Sign in again to continue." }, 401);
  c.set("user", u);
  await next();
});
app.post("/api/logout", async (c) => {
  const u = c.get("user");
  await c.env.DB.prepare("DELETE FROM sessions WHERE hash=?").bind(u.session).run();
  await c.env.ROOMS.getByName(u.id).signOut(u.session);
  return c.json({ ok: true });
});
app.post("/api/link/create", async (c) => {
  const A = "ABCDEFGHJKMNPQRSTVWXYZ23456789AB"; // 32 symbols, no look-alikes
  const code = [...crypto.getRandomValues(new Uint8Array(8))].map((x) => A[x & 31]).join("");
  await c.env.DB.batch([
    c.env.DB.prepare("DELETE FROM link_codes WHERE user_id=? OR expires<?").bind(c.get("user").id, Date.now()),
    c.env.DB.prepare("INSERT INTO link_codes VALUES (?,?,?)").bind(await sha(code), c.get("user").id, Date.now() + 300e3),
  ]);
  return c.json({ code: `${code.slice(0, 4)}-${code.slice(4)}`, seconds: 300 });
});

/* ---------- search ---------- */
app.get("/api/search", async (c) => {
  const q = (c.req.query("q") ?? "").trim().slice(0, 200);
  if (!q) return c.json({ tracks: [], live: true });
  const list = c.env.YOUTUBE_API_KEY ? playlistId(q) : "";
  if (list) {
    const p = await readPlaylist(c.env, list).catch((e) => { console.warn(String(e)); return null; });
    if (p) { await save(c.env, p.rows); return c.json({ tracks: p.rows.map(out), live: true, playlist: { name: p.name, more: p.more } }); }
  }
  if (/^https:\/\//.test(q)) {
    const r = await resolveLink(c.env, q).catch(() => null);
    if (r) await save(c.env, [r]);
    return c.json({ tracks: r ? [out(r)] : [], live: true });
  }
  const k = searchKey(q), u = c.get("user").id, live = c.req.query("live");
  // ?live=1 asks YouTube and SoundCloud, unless Saaj's own collection already has it. ?live=all always asks.
  if (live) {
    if (live !== "all" && c.env.YOUTUBE_API_KEY && enough(await searchHere(c.env, u, k), k)) return c.json({ saved: true, youtube: { on: true, tracks: [] }, soundcloud: { on: hasSc(c.env), tracks: [] } });
    const r = await searchServices(c.env, u, k), show = (f: Found) => ({ on: f.on, tracks: f.rows.map(out), problem: f.problem });
    return c.json({ youtube: show(r.youtube), soundcloud: show(r.soundcloud) });
  }
  return c.json({ tracks: (await searchHere(c.env, u, k)).map(out), live: !!c.env.YOUTUBE_API_KEY || hasSc(c.env) });
});

/* ---------- the listener's own files: details only, never audio ---------- */
app.post("/api/mine", async (c) => {
  const u = c.get("user").id, list = (await body(c)).files;
  if (!Array.isArray(list) || list.length > 200) return c.json({ error: "Send up to 200 songs at a time." }, 400);
  const rows = await Promise.all(list.map(async (f: any): Promise<Row> => ({
    id: `me:${(await sha(`${u}|${String(f?.key).slice(0, 600)}`)).slice(0, 32)}`, source: "me", title: String(f?.title || "Untitled").slice(0, 300), artist: String(f?.artist || "Unknown artist").slice(0, 200), artist_id: null, art: "",
    tags: String(f?.genre ?? "").toLowerCase().split(/[,;/]/).map((x) => x.trim()).filter((x) => x && x.length < 28).slice(0, 6).join(","), url: "", duration_ms: Math.max(0, Math.round(Number(f?.durationMs) || 0)), popularity: 40,
  })));
  const st = c.env.DB.prepare("INSERT INTO tracks (id,source,title,artist,art,tags,url,duration_ms,popularity,updated,owner) VALUES (?,'me',?,?,'',?,'',?,40,?,?) ON CONFLICT(id) DO UPDATE SET title=excluded.title,artist=excluded.artist,tags=excluded.tags,duration_ms=excluded.duration_ms");
  if (rows.length) await c.env.DB.batch(rows.map((r) => st.bind(r.id, r.title, r.artist, r.tags, r.duration_ms, Date.now(), u)));
  return c.json({ tracks: rows.map(out) });
});

/* ---------- listening ---------- */
app.post("/api/plays", async (c) => {
  const b = await body(c), dur = Math.min(864e5, Math.max(0, Number(b.durationMs) || 0)), ms = Math.min(dur || 864e5, Math.max(0, Number(b.listenedMs) || 0));
  if (ms < 2000) return c.json({ ok: true });
  await c.env.DB.prepare("INSERT INTO plays (user_id,track_id,listened_ms,duration_ms,at) SELECT ?1,id,?2,?3,?4 FROM tracks WHERE id=?5 AND (owner IS NULL OR owner=?1)").bind(c.get("user").id, Math.round(ms), Math.round(dur), Date.now(), String(b.trackId)).run();
  // Songs by artists people really listen to are collected before others.
  if (ms > 30_000) await c.env.DB.prepare("UPDATE crawl SET turn=2000+pages WHERE id=(SELECT 'UU'||substr(artist_id,3) FROM tracks WHERE id=? AND source='yt') AND turn BETWEEN 4000 AND 9999").bind(String(b.trackId)).run();
  return c.json({ ok: true });
});
app.post("/api/likes", async (c) => {
  const b = await body(c), v = Math.sign(Number(b.value) || 0), u = c.get("user").id;
  if (!v) await c.env.DB.prepare("DELETE FROM likes WHERE user_id=? AND track_id=?").bind(u, String(b.trackId)).run();
  else await c.env.DB.prepare("INSERT OR REPLACE INTO likes SELECT ?1,id,?2,?3 FROM tracks WHERE id=?4 AND (owner IS NULL OR owner=?1)").bind(u, v, Date.now(), String(b.trackId)).run();
  return c.json({ ok: true });
});

async function profileFor(env: Env, user: string) {
  const [plays, likes] = await env.DB.batch<any>([
    env.DB.prepare(`SELECT ${COLS},p.listened_ms AS listenedMs,p.duration_ms AS durationMs,p.at FROM plays p JOIN tracks t ON t.id=p.track_id WHERE p.user_id=? ORDER BY p.at DESC LIMIT 1000`).bind(user),
    env.DB.prepare(`SELECT ${COLS},l.value,l.at FROM likes l JOIN tracks t ON t.id=l.track_id WHERE l.user_id=? ORDER BY l.at DESC LIMIT 1000`).bind(user),
  ]);
  const p = plays.results as (Row & Play)[], l = likes.results as (Row & Like)[];
  return { plays: p, likes: l, profile: buildProfile(p, l, Date.now()) };
}
/** Songs that listeners play within half an hour of the seed. */
async function coplay(env: Env, seed: string) {
  const r = await env.DB.prepare("SELECT b.track_id AS id, COUNT(DISTINCT b.user_id||'/'||(b.at/86400000)) AS n FROM (SELECT * FROM plays WHERE track_id=? ORDER BY at DESC LIMIT 500) a JOIN plays b ON b.user_id=a.user_id AND b.at BETWEEN a.at-1800000 AND a.at+1800000 WHERE b.track_id<>a.track_id AND b.listened_ms>30000 GROUP BY b.track_id ORDER BY n DESC LIMIT 100").bind(seed).all<{ id: string; n: number }>();
  return new Map(r.results.map((x) => [x.id, x.n]));
}
async function pool(env: Env, user: string, seeds: Row[], tags: string[], region: string) {
  const fresh = await Promise.all([
    ...seeds.slice(0, 3).map((s) => (s.source === "yt" && s.artist_id && env.YOUTUBE_API_KEY ? quiet(ytArtist(env, s.artist_id)) : s.source === "sc" && hasSc(env) ? quiet(scRelated(env, s.id.slice(3))) : Promise.resolve([]))),
    env.YOUTUBE_API_KEY ? quiet(ytChart(env, region)) : Promise.resolve([]),
  ]);
  const found = fresh.flat();
  await save(env, [...new Map(found.map((r) => [r.id, r])).values()]);
  const db = await env.DB.batch<Row>([
    env.DB.prepare(`SELECT ${COLS} FROM tracks t WHERE t.owner IS NULL ORDER BY t.popularity DESC LIMIT 250`),
    // Jumps to random places instead of shuffling the whole collection, which would read every song.
    ...Array.from({ length: 5 }, () => env.DB.prepare(`SELECT ${COLS} FROM tracks t WHERE t.rowid>=(SELECT abs(random())%((SELECT max(rowid) FROM tracks)+1)) AND t.owner IS NULL LIMIT 30`)),
    env.DB.prepare(`SELECT ${COLS} FROM tracks t WHERE t.owner=? ORDER BY random() LIMIT 200`).bind(user),
    ...seeds.slice(0, 5).map((s) => env.DB.prepare(`SELECT ${COLS} FROM tracks t WHERE t.artist=? AND (t.owner IS NULL OR t.owner=?) LIMIT 40`).bind(s.artist, user)),
    ...tags.slice(0, 5).map((t) => env.DB.prepare(`SELECT ${COLS} FROM (SELECT rowid AS r FROM song_index WHERE song_index MATCH ? LIMIT 500) x JOIN tracks t ON t.rowid=x.r ORDER BY t.popularity DESC LIMIT 80`).bind(`tags:"${t.replaceAll('"', "")}"`)),
  ]);
  const all = new Map(found.map((r) => [r.id, r]));
  for (const x of db) for (const r of x.results) if (!all.has(r.id)) all.set(r.id, r);
  return { rows: [...all.values()], related: new Set(fresh.slice(0, -1).flat().map((r) => r.id)) };
}
const adventure = (v: string | undefined) => { const n = Number(v ?? 40) / 100; return Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : 0.4; };
const region = (c: any) => { const r = c.req.raw.cf?.country; return typeof r === "string" && /^[A-Z]{2}$/.test(r) ? r : "US"; };

app.get("/api/radio", async (c) => {
  const id = c.req.query("seed") ?? "";
  const seed = await c.env.DB.prepare(`SELECT ${COLS} FROM tracks t WHERE t.id=? AND (t.owner IS NULL OR t.owner=?)`).bind(id, c.get("user").id).first<Row>();
  if (!seed) return c.json({ tracks: [] });
  const [{ profile }, co, p] = await Promise.all([profileFor(c.env, c.get("user").id), coplay(c.env, id), pool(c.env, c.get("user").id, [seed], seed.tags.split(",").filter(Boolean), region(c))]);
  const missing = [...co.keys()].filter((k) => !p.rows.some((r) => r.id === k)).slice(0, 80);
  if (missing.length) p.rows.push(...(await c.env.DB.prepare(`SELECT ${COLS} FROM tracks t WHERE t.owner IS NULL AND t.id IN (${missing.map(() => "?").join()})`).bind(...missing).all<Row>()).results);
  // In the background only the listener's own files may play, so only those are suggested.
  const picks = rank(c.req.query("mine") ? p.rows.filter((r) => r.source === "me") : p.rows, profile, { now: Date.now(), limit: 20, seed, coplay: co, related: p.related, adventure: adventure(c.req.query("adventure")), exclude: new Set((c.req.query("exclude") ?? "").split(",").slice(0, 200)) });
  return c.json({ tracks: (picks as unknown as (Row & { why: string })[]).map(out) });
});

app.get("/api/home", async (c) => {
  const { plays, likes, profile } = await profileFor(c.env, c.get("user").id), now = Date.now(), adv = adventure(c.req.query("adventure"));
  const good = plays.filter((p) => p.listenedMs > 30_000), seeds = [...new Map([...good.slice(0, 5), ...likes.filter((l) => l.value > 0).slice(0, 5)].map((t) => [t.id, t as Row])).values()];
  const topTags = [...profile.tags].filter((t) => t[1] > 0).sort((a, b) => b[1] - a[1]).slice(0, 5).map((t) => t[0]);
  const p = await pool(c.env, c.get("user").id, seeds, topTags, region(c)), used = new Set<string>();
  const pick = (limit: number, o: object, keep = (_: Row) => true) => {
    const r = rank(p.rows.filter(keep), profile, { now, limit, adventure: adv, exclude: used, ...o }) as unknown as (Row & { why: string })[];
    r.forEach((t) => used.add(t.id));
    return r.map(out);
  };
  const shelves = [{ id: "mix", title: "Your mix", tracks: pick(12, {}) }];
  if (seeds[0]) shelves.push({ id: "because", title: `After ${seeds[0].title}`, tracks: pick(8, { seed: seeds[0] }) });
  shelves.push({ id: "new", title: plays.length ? "Not heard yet" : "Good places to start", tracks: pick(8, { adventure: 0.9 }, (r) => !profile.last.has(r.id)) });
  const again = [...new Map(good.map((t) => [t.id, t as Row])).values()].slice(0, 8);
  if (again.length > 2) shelves.push({ id: "again", title: "Played lately", tracks: again.map((r) => out({ ...r, why: undefined })) });
  return c.json({ shelves: shelves.filter((s) => s.tracks.length), learned: profile.size, tags: topTags });
});

/* ---------- library ---------- */
app.get("/api/library", async (c) => {
  const u = c.get("user").id;
  const [likes, lists, items] = await c.env.DB.batch<any>([
    c.env.DB.prepare(`SELECT ${COLS},l.value FROM likes l JOIN tracks t ON t.id=l.track_id WHERE l.user_id=? ORDER BY l.at DESC`).bind(u),
    c.env.DB.prepare("SELECT id,name FROM playlists WHERE user_id=? ORDER BY created DESC").bind(u),
    c.env.DB.prepare(`SELECT ${COLS},x.playlist_id AS pid FROM playlist_tracks x JOIN playlists p ON p.id=x.playlist_id JOIN tracks t ON t.id=x.track_id WHERE p.user_id=? ORDER BY x.at`).bind(u),
  ]);
  return c.json({
    likes: likes.results.filter((r: any) => r.value > 0).map(out), blocked: likes.results.filter((r: any) => r.value < 0).map((r: any) => r.id),
    playlists: lists.results.map((l: any) => ({ ...l, tracks: items.results.filter((i: any) => i.pid === l.id).map(out) })),
  });
});
app.post("/api/playlists", async (c) => {
  const b = await body(c), name = String(b.name ?? "").trim().slice(0, 80), id = crypto.randomUUID();
  if (!name) return c.json({ error: "Give the playlist a name." }, 400);
  const ids = Array.isArray(b.trackIds) ? b.trackIds.slice(0, 200).map(String) : [], now = Date.now(), add = c.env.DB.prepare("INSERT OR IGNORE INTO playlist_tracks SELECT ?1,id,?2 FROM tracks WHERE id=?3 AND (owner IS NULL OR owner=?4)");
  await c.env.DB.batch([c.env.DB.prepare("INSERT INTO playlists VALUES (?,?,?,?)").bind(id, c.get("user").id, name, now), ...ids.map((t: string, i: number) => add.bind(id, now + i, t, c.get("user").id))]);
  return c.json({ id, name });
});
app.delete("/api/playlists/:id", async (c) => {
  const id = c.req.param("id"), u = c.get("user").id;
  await c.env.DB.batch([
    c.env.DB.prepare("DELETE FROM playlist_tracks WHERE playlist_id IN (SELECT id FROM playlists WHERE id=? AND user_id=?)").bind(id, u),
    c.env.DB.prepare("DELETE FROM playlists WHERE id=? AND user_id=?").bind(id, u),
  ]);
  return c.json({ ok: true });
});
app.post("/api/playlists/:id/tracks", async (c) => {
  await c.env.DB.prepare("INSERT OR IGNORE INTO playlist_tracks SELECT p.id,t.id,?1 FROM playlists p, tracks t WHERE p.id=?2 AND p.user_id=?3 AND t.id=?4 AND (t.owner IS NULL OR t.owner=?3)").bind(Date.now(), c.req.param("id"), c.get("user").id, String((await body(c)).trackId)).run();
  return c.json({ ok: true });
});
app.delete("/api/playlists/:id/tracks/:track", async (c) => {
  await c.env.DB.prepare("DELETE FROM playlist_tracks WHERE track_id=? AND playlist_id IN (SELECT id FROM playlists WHERE id=? AND user_id=?)").bind(c.req.param("track"), c.req.param("id"), c.get("user").id).run();
  return c.json({ ok: true });
});
app.all("/api/*", (c) => c.json({ error: "Not found" }, 404));
export default { fetch: app.fetch, scheduled: (_: ScheduledController, env: Env, ctx: ExecutionContext) => ctx.waitUntil(collect(env)) } satisfies ExportedHandler<Env>;
