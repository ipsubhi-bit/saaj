import { describe, expect, it } from "vitest";
import { type State, type Track, afterQueue, current, initial, mixed, position, reduce } from "../src/shared/player";
import { splitTitle } from "../src/shared/title";
const t = (n: number): Track => ({ id: `sc:${n}`, source: "sc", title: "T" + n, artist: "A", art: "", url: "https://x.y", durationMs: 100_000 });
const q = (s: State) => current(s)!.qid;
const load = () => reduce(initial(), { type: "set", tracks: [t(1), t(2), t(3)], index: 0 }, "phone", 1000);
const start = () => { const s = load(); return reduce(s, { type: "report", qid: q(s), ms: 0, durationMs: 100_000 }, "phone", 1000); };

describe("shared player", () => {
  it("plays on the device that starts it, and others only control it", () => { let s = start(); expect(s.activeId).toBe("phone"); s = reduce(s, { type: "pause" }, "pc", 6000); expect([s.activeId, s.playing, position(s, 99_000)]).toEqual(["phone", false, 5000]); });
  it("keeps the position when moving to another device", () => { const s = reduce(start(), { type: "transfer", deviceId: "pc" }, "phone", 31_000); expect([s.activeId, s.playing, position(s, 31_000)]).toEqual(["pc", true, 30_000]); });
  it("holds the clock until sound starts", () => { const s = load(); expect(position(s, 9000)).toBe(0); expect(position(reduce(s, { type: "report", qid: q(s), ms: 0, durationMs: 100_000 }, "phone", 9000), 10_000)).toBe(1000); });
  it("ignores progress from a device that is not playing", () => { const s = start(); expect(reduce(s, { type: "ended", qid: q(s) }, "pc", 2000)).toBe(s); });
  it("ignores a late 'ended' for an earlier song", () => { const s = start(), old = q(s), n = reduce(s, { type: "next" }, "pc", 2000); expect(reduce(n, { type: "ended", qid: old }, "phone", 2100)).toBe(n); });
  it("stops after five broken songs in a row", () => { let s = reduce(start(), { type: "repeat", mode: "all" }, "phone", 1); for (let i = 0; i < 5; i++) s = reduce(s, { type: "failed", qid: q(s) }, "phone", 2); expect(s.playing).toBe(false); });
  it("keeps the current song when an earlier one is removed", () => { let s = reduce(start(), { type: "next" }, "phone", 1); const cur = q(s); s = reduce(s, { type: "remove", qid: s.queue[0].qid }, "pc", 2); expect(q(s)).toBe(cur); });
  it("rejects malformed tracks", () => { const s = initial(); expect(reduce(s, { type: "set", tracks: [{ id: "yt:<script>" } as any], index: 0 }, "x", 1)).toBe(s); });
});
it("cleans titles", () => {
  expect(splitTitle("Numb (Official Music Video) - Linkin Park", "Linkin Park")).toEqual({ title: "Numb", artist: "Linkin Park" });
  expect(splitTitle("Adele - Hello (Official Music Video)", "AdeleVEVO")).toEqual({ title: "Hello", artist: "Adele" });
});
it("carries on through the other files when the queue runs out", () => { const f = ["a", "b", "c", "d"].map((id) => ({ id })); expect(afterQueue(f, "c", new Set(["c", "a"])).map((x) => x.id)).toEqual(["d", "b"]); });
it("mixes files the same way for one seed", () => { const f = [..."abcdefgh"].map((id) => ({ id })), a = mixed(f, "s1"); expect(mixed(f, "s1")).toEqual(a); expect(mixed(f, "s2")).not.toEqual(a); expect(new Set(a).size).toBe(8); });
describe("the iPhone app playing alone", () => {
  it("a pause meant for the song before does not stop this one", () => { const s = start(), old = s.queue[0].qid, n = here(s, { qid: s.queue[1].qid }); expect(reduce(n, { type: "pause", qid: old }, "phone", 6000)).toBe(n); expect(reduce(n, { type: "pause", qid: q(n) }, "phone", 6000).playing).toBe(false); expect(reduce(n, { type: "pause" }, "pc", 6000).playing).toBe(false); });
  const here = (s: State, x: object, from = "phone") => reduce(s, { type: "here", qid: "?", ms: 3000, durationMs: 90_000, playing: true, ...x } as any, from, 5000);
  const mineTrack = { id: "me:" + "a".repeat(32), title: "Mine", artist: "Me", durationMs: 90_000 };
  it("moves the account to the song it is on without steering it", () => {
    const s = start(), n = here(s, { qid: s.queue[2].qid });
    expect(n).toMatchObject({ index: 2, positionMs: 3000, playing: true, waiting: false, cue: s.cue, activeId: "phone" });
  });
  it("puts a file that was not queued after the song it replaced", () => {
    const s = start(), n = here(s, { qid: "file:x", track: mineTrack });
    expect(n.queue.map((x) => x.title)).toEqual(["T1", "Mine", "T2", "T3"]); expect(current(n)!.title).toBe("Mine");
    expect(here(s, { qid: "file:x" })).toBe(s);
  });
  it("never takes the music from another device", () => { const s = start(); expect(here(s, { qid: s.queue[1].qid }, "other")).toBe(s); });
  it("keeps to the queue limit", () => { let s = start(); s = reduce(s, { type: "add", tracks: Array.from({ length: 300 }, (_, i) => t(i + 10)) }, "phone", 2000); const n = here({ ...s, index: 5 }, { qid: "file:x", track: mineTrack }); expect(n.queue.length).toBe(200); expect(current(n)!.title).toBe("Mine"); });
});
