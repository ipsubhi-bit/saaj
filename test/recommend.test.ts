import { describe, expect, it } from "vitest";
import { type Cand, artistKey, buildProfile, rank, signal } from "../src/server/recommend";
const now = 1.8e12, random = () => 0.5;
const c = (id: string, artist: string, tags: string, popularity = 50): Cand => ({ id, title: "Song " + id, artist, tags, popularity });
const cat = [c("r1", "Rocker", "rock,90s"), c("r2", "Rocker", "rock"), c("r3", "Band", "rock,indie"), c("r4", "Four", "rock"), c("e1", "DJ", "electronic,dance", 60), c("e2", "Synth", "electronic", 60), c("p1", "Pop", "pop", 90)];
const played = (x: Cand, frac = 1, ago = 5 * 864e5) => ({ ...x, listenedMs: 200_000 * frac, durationMs: 200_000, at: now - ago });
const go = (plays: any[], likes: any[] = [], o = {}) => rank(cat, buildProfile(plays, likes, now), { now, limit: 7, random, ...o });

describe("suggestions", () => {
  it("reads finishing as liking and bailing as disliking", () => { expect(signal(200_000, 200_000)).toBe(1); expect(signal(5000, 200_000)).toBeLessThan(0); });
  it("falls back to popular songs for a new listener", () => expect(go([])[0].id).toBe("p1"));
  it("learns a genre from what was finished", () => { const ids = go([played(cat[0]), played(cat[2])]).map((x) => x.id); expect(ids.indexOf("r4")).toBeLessThan(ids.indexOf("e1")); });
  it("moves away from a genre that keeps being skipped", () => { const ids = go([played(cat[4], 0.03), played(cat[5], 0.03), played(cat[0])]).map((x) => x.id); expect(ids.slice(-2).sort()).toEqual(["e1", "e2"]); });
  it("never returns blocked, excluded or seed songs", () => { const ids = go([], [{ ...cat[6], value: -1, at: now }], { exclude: new Set(["e1"]), seed: cat[0] }).map((x) => x.id); expect(ids).not.toContain("p1"); expect(ids).not.toContain("e1"); expect(ids).not.toContain("r1"); });
  it("does not repeat a song heard an hour ago first", () => expect(go([played(cat[0], 1, 36e5)])[0].id).not.toBe("r1"));
  it("uses what people play together", () => expect(go([], [], { seed: cat[0], coplay: new Map([["e2", 9]]) }).slice(0, 3).map((x) => x.id)).toContain("e2"));
  it("mixes artists instead of clumping them", () => { const many = Array.from({ length: 10 }, (_, i) => c("m" + i, "Same", "rock")).concat(cat); const r = rank(many, buildProfile([played(many[0])], [], now), { now, limit: 6, random }); expect(new Set(r.map((x) => artistKey(x.artist))).size).toBeGreaterThan(3); });
  it("adventure favours unheard songs", () => { const plays = [played(cat[0]), played(cat[0]), played(cat[0])]; const pos = (adventure: number) => go(plays, [], { adventure }).findIndex((x) => x.id === "r1"); expect(pos(1)).toBeGreaterThan(pos(0)); });
  it("drops duplicate uploads of one song", () => { const d = [{ ...c("a", "X", "pop"), title: "Hello" }, { ...c("b", "X", "pop"), title: "Hello (Lyrics)" }]; expect(rank(d, buildProfile([], [], now), { now, limit: 5, random })).toHaveLength(1); });
});
