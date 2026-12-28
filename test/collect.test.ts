import { readFileSync, readdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DAILY_WRITES, collect } from "../src/server/collect";
import { enough, searchHere } from "../src/server/search";
import { save } from "../src/server/sources";

/** The real tables and word index, in memory, behind D1's interface. */
function database() {
  const db = new DatabaseSync(":memory:");
  for (const f of readdirSync("migrations").sort()) db.exec(readFileSync("migrations/" + f, "utf8"));
  const stmt = (sql: string, a: any[] = []): any => {
    const all = () => { const st = db.prepare(sql); const results = st.columns().length ? st.all(...a) : (st.run(...a), []); return { results, meta: { rows_written: /^(INSERT|UPDATE|DELETE)/.test(sql) ? 5 : 0 } }; };
    return { bind: (...b: any[]) => stmt(sql, b), all: async () => all(), run: async () => all(), first: async () => all().results[0] ?? null, now: all };
  };
  return { db, env: { YOUTUBE_API_KEY: "k", DB: { prepare: (s: string) => stmt(s), batch: async (l: any[]) => l.map((x) => x.now()) } } as any };
}
const vid = (n: number) => `v${String(n).padStart(10, "0")}`;
const video = (id: string) => ({ id, snippet: { title: `Artist - Song ${Number(id.slice(1))}`, channelTitle: "Artist", channelId: "UCaaaaaaaaaaaaaaaaaaaaaa", categoryId: "10" }, contentDetails: { duration: "PT3M" }, statistics: { viewCount: 5000 }, status: { embeddable: true } });
let calls: string[], fail = "", lost = new Set<string>(), size = 120;
beforeEach(() => {
  calls = []; fail = ""; lost = new Set(); size = 120;
  vi.stubGlobal("fetch", async (x: string) => {
    const u = new URL(x), kind = u.pathname.split("/").pop()!; calls.push(kind);
    if (fail) return new Response(JSON.stringify({ error: { errors: [{ reason: "quotaExceeded" }] } }), { status: Number(fail) });
    if (kind === "playlistItems") { const at = Number(u.searchParams.get("pageToken") || 0); return Response.json({ items: Array.from({ length: Math.min(50, size - at) }, (_, i) => ({ contentDetails: { videoId: vid(at + i) } })), ...(at + 50 < size ? { nextPageToken: String(at + 50) } : {}) }); }
    return Response.json({ items: (u.searchParams.get("id") ?? "").split(",").filter((i) => i && !lost.has(i)).map(video) });
  });
});
afterEach(() => vi.unstubAllGlobals());
const T = Date.UTC(2026, 11, 28, 1);
const only = (db: DatabaseSync, id: string, turn = 0) => { db.exec("DELETE FROM crawl"); db.prepare("INSERT INTO crawl (id,turn) VALUES (?,?)").run(id, turn); };
const count = (db: DatabaseSync, w = "1") => (db.prepare(`SELECT count(*) n FROM tracks WHERE ${w}`).get() as any).n;

it("reads a whole playlist over several runs, using no searches", async () => {
  const { db, env } = database(); only(db, "PLtest1234567");
  for (let i = 0; i < 3; i++) await collect(env, T + i * 3e5);
  expect(count(db, "id LIKE 'yt:v000%'")).toBe(120); expect(calls).not.toContain("search");
  expect(db.prepare("SELECT pages,turn FROM crawl WHERE id='PLtest1234567'").get()).toMatchObject({ pages: -1, turn: T + 6e5 + 4 * 864e5 });
  expect((await searchHere(env, "u", "artist song 77"))[0].title).toBe("Song 77");
});
it("keeps its place when YouTube's allowance runs out", async () => {
  const { db, env } = database(); only(db, "PLtest1234567"); await collect(env, T); fail = "403"; await collect(env, T + 3e5);
  expect(db.prepare("SELECT page,pages FROM crawl WHERE id='PLtest1234567'").get()).toEqual({ page: "50", pages: 1 });
});
it("sets a missing playlist aside", async () => {
  const { db, env } = database(); only(db, "PLtest1234567"); db.exec("UPDATE tracks SET updated=" + T); fail = "404"; await collect(env, T);
  expect((db.prepare("SELECT turn FROM crawl").get() as any).turn).toBe(T + 14 * 864e5);
});
it("stops at the daily write budget, and starts again the next day", async () => {
  const { db, env } = database(); only(db, "PLtest1234567"); db.prepare("INSERT INTO notes VALUES ('writes',?)").run(`2026-12-28|${DAILY_WRITES}`);
  expect(await collect(env, T)).toMatchObject({ stopped: "daily budget used" }); expect(calls).toHaveLength(0);
  expect(await collect(env, T + 864e5)).toMatchObject({ songs: 50 });
});
it("refreshes old details and removes deleted videos, but keeps a listener's playlist intact", async () => {
  const { db, env } = database(); db.exec("DELETE FROM tracks WHERE source='yt'"); only(db, "PLtest1234567"); size = 20; await collect(env, T);
  db.exec(`UPDATE tracks SET updated=${T - 25 * 864e5}`); db.prepare("INSERT INTO playlist_tracks VALUES ('p',?,1)").run("yt:" + vid(4));
  lost = new Set([vid(3), vid(4)]); db.exec("DELETE FROM notes WHERE key='refresh'"); const r: any = await collect(env, T + 3e5);
  expect(r).toMatchObject({ refreshed: 18, removed: 2 }); expect(count(db, `id='yt:${vid(3)}'`)).toBe(0);
  expect((db.prepare("SELECT title FROM tracks WHERE id=?").get("yt:" + vid(4)) as any).title).toBe("No longer on YouTube");
  expect(count(db, `source='yt' AND updated<${T - 20 * 864e5}`)).toBe(0); expect(await searchHere(env, "u", "song 3")).toHaveLength(0);
});
it("finds saved songs by the start of words, any accent and any script, and hides other people's files", async () => {
  const { db, env } = database(), row = (id: string, title: string, artist: string, popularity = 70) => ({ id: "yt:" + id, source: "yt" as const, title, artist, artist_id: null, art: "", tags: "", url: "", duration_ms: 1, popularity });
  await save(env, [row("a", "São Paulo", "The Weeknd"), row("b", "तुम ही हो", "Arijit Singh"), row("c", "Zebra Crossing Live", "Someone", 20)]);
  db.exec("INSERT INTO tracks (id,source,title,artist,url,updated,owner) VALUES ('me:1','me','Zebra mine','X','',0,'u')");
  const f = async (q: string, u = "u") => (await searchHere(env, u, q)).map((r) => r.title);
  expect(await f("sao pau")).toEqual(["São Paulo"]); expect(await f("तुम ही")).toEqual(["तुम ही हो"]); expect(await f("zebra")).toEqual(["Zebra mine", "Zebra Crossing Live"]); expect(await f("zebra", "v")).toEqual(["Zebra Crossing Live"]); expect(await f('"*(')).toEqual([]);
  expect(enough(await searchHere(env, "u", "the weeknd sao paulo"), "the weeknd sao paulo")).toBe(true); expect(enough(await searchHere(env, "u", "zebra crossing"), "zebra crossing")).toBe(false);
});
