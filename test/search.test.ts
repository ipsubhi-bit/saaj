import { afterEach, expect, it, vi } from "vitest";
import { searchKey, searchServices } from "../src/server/search";

/** Just enough of D1 for the cache, the daily limit and saving songs. */
function fakeEnv(keys: object) {
  const cache = new Map<string, string>(), tries = new Map<string, number>(), saved: any[] = [];
  const stmt = (sql: string, a: any[] = []): any => ({
    bind: (...b: any[]) => stmt(sql, b), a,
    first: async () => (sql.includes("FROM cache") ? (cache.has(a[0]) ? { json: cache.get(a[0]) } : null) : (tries.set(a[0], (tries.get(a[0]) ?? 0) + 1), { n: tries.get(a[0]) })),
    run: async () => { cache.set(a[0], a[1]); },
  });
  return { env: { ...keys, DB: { prepare: (s: string) => stmt(s), batch: async (l: any[]) => { saved.push(...l); } } } as any, saved };
}
const video = (id: string, title: string, channel: string, views = 1000) => ({ id, snippet: { title, channelTitle: channel, channelId: "UC" + channel, categoryId: "10" }, contentDetails: { duration: "PT3M20S" }, statistics: { viewCount: views }, status: { embeddable: true } });
const net = (f: (u: URL) => any) => { const calls: string[] = []; vi.stubGlobal("fetch", async (x: string) => { const u = new URL(x); calls.push(u.pathname.split("/").pop()!); const r = f(u); return new Response(JSON.stringify(r.body ?? r), { status: r.status ?? 200 }); }); return calls; };
afterEach(() => vi.unstubAllGlobals());

const world = (u: URL) => {
  if (u.pathname.endsWith("/token")) return { access_token: "t" };
  if (u.host === "api.soundcloud.com") return { collection: [{ urn: "soundcloud:tracks:77", title: "Numb remix", user: { username: "DJ" }, access: "playable", duration: 1000, permalink_url: "https://soundcloud.com/dj/numb" }] };
  if (u.pathname.endsWith("/search")) return { items: [{ id: { videoId: "aaaaaaaaaaa" } }] };
  if (u.pathname.endsWith("/playlistItems")) return { items: ["aaaaaaaaaaa", "bbbbbbbbbbb"].map((videoId) => ({ contentDetails: { videoId } })) };
  return { items: u.searchParams.get("id")!.split(",").map((id) => video(id, id[0] === "a" ? "Numb" : "Faint", "Linkin Park")) };
};
const KEYS = { YOUTUBE_API_KEY: "k", SOUNDCLOUD_CLIENT_ID: "i", SOUNDCLOUD_CLIENT_SECRET: "s" };

it("asks both services, keeps them apart, and saves what it finds", async () => {
  const { env, saved } = fakeEnv(KEYS); net(world);
  const r = await searchServices(env, "u", "numb");
  expect(r.youtube.rows.map((x) => x.id)).toEqual(["yt:aaaaaaaaaaa"]); expect(r.soundcloud.rows.map((x) => x.id)).toEqual(["sc:77"]); expect(saved).toHaveLength(3); // two songs, and the channel to collect from later
});
it("adds an artist's other songs when the artist is what was searched", async () => {
  const { env } = fakeEnv(KEYS); net(world);
  expect((await searchServices(env, "u", "linkin park")).youtube.rows.map((x) => x.title)).toEqual(["Numb", "Faint"]);
});
it("uses the cache for a repeated search, however it was typed", async () => {
  const { env } = fakeEnv(KEYS), calls = net(world);
  await searchServices(env, "u", searchKey("Numb")); await searchServices(env, "v", searchKey("  numb "));
  expect(calls.filter((c) => c === "search")).toHaveLength(1);
});
it("says so when the daily limit is reached, and still shows the other service", async () => {
  const { env } = fakeEnv(KEYS); net((u) => (u.pathname.endsWith("/search") ? { status: 403, body: { error: { errors: [{ reason: "quotaExceeded" }] } } } : world(u)));
  const r = await searchServices(env, "u", "numb");
  expect(r.youtube.problem).toMatch(/limit is used up/); expect(r.soundcloud.rows).toHaveLength(1);
});
it("stops one person using up everyone's searches", async () => {
  const { env } = fakeEnv({ YOUTUBE_API_KEY: "k" }), calls = net(world);
  let last; for (let i = 0; i < 42; i++) last = await searchServices(env, "u", "song " + i);
  expect(calls.filter((c) => c === "search")).toHaveLength(40); expect(last!.youtube.problem).toMatch(/today's YouTube searches/);
});
it("asks nothing when no keys are set", async () => {
  const { env } = fakeEnv({}), calls = net(world), r = await searchServices(env, "u", "numb");
  expect(calls).toHaveLength(0); expect(r.youtube.on || r.soundcloud.on).toBe(false);
});
