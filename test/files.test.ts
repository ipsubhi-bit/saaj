import { beforeEach, expect, it, vi } from "vitest";
const sent: any[] = []; let hear: (m: any) => void = () => {};
vi.mock("../src/web/files", () => ({ mine: { uri: () => "file1" }, native: { send: (m: any) => sent.push(m), on: (f: any) => { hear = f; } } }));
import { myFiles } from "../src/web/players";
const song = { id: "me:1", durationMs: 100_000, title: "T", artist: "A" } as any, state = (playing: boolean, turn = 1) => hear({ t: "state", turn, playing, ms: 5000, durationMs: 100_000 });
beforeEach(() => { sent.length = 0; });
it("a late 'playing' report after a pause does not start the music again", async () => {
  const on = { playing: vi.fn(), paused: vi.fn(), ended: vi.fn(), failed: vi.fn() }, p = await myFiles(null as any, on);
  p.load(song, 0, true); p.pause(); sent.length = 0;
  state(true); expect(on.playing).not.toHaveBeenCalled(); expect(sent).toEqual([{ t: "pause" }]);
  state(false); state(true); expect(on.playing).toHaveBeenCalledTimes(1); // silence was confirmed, so this is a real start, such as after a phone call
});
it("pressing play again right after a pause works", async () => {
  const on = { playing: vi.fn(), paused: vi.fn(), ended: vi.fn(), failed: vi.fn() }, p = await myFiles(null as any, on);
  p.load(song, 0, true); p.pause(); p.play(); state(true); expect(on.playing).toHaveBeenCalledTimes(1);
});
