export type Track = { id: string; source: "yt" | "sc" | "me"; title: string; artist: string; art: string; url: string; durationMs: number; why?: string };
export type Item = Track & { qid: string };
export type Device = { id: string; name: string; kind: "windows" | "android" | "iphone" | "web" };
export type State = {
  rev: number; queue: Item[]; index: number; playing: boolean;
  positionMs: number; at: number; durationMs: number;
  volume: number; repeat: "off" | "all" | "one"; activeId: string | null; fails: number;
  /** Goes up whenever the player must jump, so ordinary progress reports never cause a seek. */
  cue: number;
  /** True until the playing device confirms sound, so the clock never runs ahead of the music. */
  waiting?: boolean;
};
export type Cmd =
  | { type: "play" | "next" | "prev" | "shuffle" | "clear" }
  /** With a qid, only that song is paused: a player that is closing must not stop the song that took over. */
  | { type: "pause"; qid?: string }
  | { type: "seek"; ms: number }
  | { type: "volume"; value: number }
  | { type: "repeat"; mode: State["repeat"] }
  | { type: "jump" | "remove"; qid: string }
  | { type: "transfer"; deviceId: string }
  | { type: "set"; tracks: Track[]; index: number }
  | { type: "add" | "playNext"; tracks: Track[] }
  /** The three below are only accepted from the device that is playing. */
  | { type: "report"; qid: string; ms: number; durationMs: number }
  | { type: "ended" | "failed"; qid: string }
  /** The iPhone app, playing alone while its page sleeps, says which song it is on. */
  | { type: "here"; qid: string; track?: Track; ms: number; durationMs: number; playing: boolean };

export const MAX_QUEUE = 200;
export const initial = (): State => ({ rev: 0, queue: [], index: 0, playing: false, positionMs: 0, at: 0, durationMs: 0, volume: 80, repeat: "off", activeId: null, fails: 0, cue: 0 });

export const position = (s: State, now: number) => {
  const p = s.positionMs + (s.playing && !s.waiting ? Math.max(0, now - s.at) : 0);
  return s.durationMs ? Math.min(p, s.durationMs) : p;
};
export const current = (s: State): Item | undefined => s.queue[s.index];

const uid = () => crypto.randomUUID().slice(0, 12);
const num = (v: unknown, lo: number, hi: number) => (typeof v === "number" && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : lo);
const https = (v: unknown) => (typeof v === "string" && v.startsWith("https://") ? v.slice(0, 600) : "");

/** Keeps only well-formed tracks, since these arrive from clients. */
export function cleanTracks(list: unknown): Item[] {
  if (!Array.isArray(list)) return [];
  return list.slice(0, MAX_QUEUE).flatMap((t) => {
    if (!t || typeof t.id !== "string" || !/^(yt:[\w-]{11}|sc:\d{1,20}|me:[0-9a-f]{32})$/.test(t.id)) return [];
    return [{
      qid: uid(), id: t.id, source: t.id.slice(0, 2), title: String(t.title ?? "").slice(0, 300), artist: String(t.artist ?? "").slice(0, 200),
      art: https(t.art), url: https(t.url), durationMs: num(t.durationMs, 0, 864e5), ...(typeof t.why === "string" ? { why: t.why.slice(0, 120) } : {}),
    } as Item];
  });
}

/** The single source of truth for what every command does. Runs on the server. */
export function reduce(s: State, cmd: Cmd, from: string, now: number, random = Math.random): State {
  const n: State = { ...s, positionMs: position(s, now), at: now, rev: s.rev + 1 };
  const goto = (i: number, playing = true) => { n.index = i; n.positionMs = 0; n.playing = playing; n.durationMs = n.queue[i]?.durationMs ?? 0; n.cue++; n.waiting = true; };
  const claim = () => { n.activeId ??= from; };
  const isPlayer = from === s.activeId;
  switch (cmd.type) {
    case "play": if (!n.queue.length) return s; claim(); n.playing = true; n.fails = 0; return n;
    case "pause": if (cmd.qid && current(s)?.qid !== cmd.qid) return s; n.playing = false; return n;
    case "seek": n.positionMs = num(cmd.ms, 0, n.durationMs || 864e5); n.cue++; return n;
    case "volume": n.volume = Math.round(num(cmd.value, 0, 100)); return n;
    case "repeat": if (!["off", "all", "one"].includes(cmd.mode)) return s; n.repeat = cmd.mode; return n;
    case "next":
      if (!n.queue.length) return s;
      if (n.index + 1 < n.queue.length) goto(n.index + 1); else if (n.repeat === "all") goto(0); else return s;
      claim(); return n;
    case "prev":
      if (!n.queue.length) return s;
      claim(); goto(n.positionMs > 4000 ? n.index : Math.max(0, n.index - 1)); return n;
    case "jump": { const i = n.queue.findIndex((t) => t.qid === cmd.qid); if (i < 0) return s; claim(); n.fails = 0; goto(i); return n; }
    case "remove": {
      const i = n.queue.findIndex((t) => t.qid === cmd.qid);
      if (i < 0) return s;
      n.queue = n.queue.filter((_, k) => k !== i);
      if (i < n.index) n.index--;
      else if (i === n.index) { const more = i < n.queue.length; goto(more ? i : Math.max(0, i - 1), n.playing && more); }
      return n;
    }
    case "clear": n.queue = n.queue.slice(0, n.index + 1); return n;
    case "shuffle": {
      const rest = n.queue.slice(n.index + 1);
      for (let i = rest.length - 1; i > 0; i--) { const j = Math.floor(random() * (i + 1)); [rest[i], rest[j]] = [rest[j], rest[i]]; }
      n.queue = [...n.queue.slice(0, n.index + 1), ...rest]; return n;
    }
    case "transfer": if (typeof cmd.deviceId !== "string") return s; if (n.activeId !== cmd.deviceId) n.waiting = true; n.activeId = cmd.deviceId; n.cue++; return n;
    case "set": { const q = cleanTracks(cmd.tracks); if (!q.length) return s; n.queue = q; claim(); n.fails = 0; goto(Math.floor(num(cmd.index, 0, q.length - 1))); return n; }
    case "add": case "playNext": {
      const add = cleanTracks(cmd.tracks);
      if (!add.length) return s;
      const wasEmpty = !n.queue.length, cut = cmd.type === "add" ? n.queue.length : n.index + 1;
      n.queue = [...n.queue.slice(0, cut), ...add, ...n.queue.slice(cut)];
      // Drop songs already played before refusing new ones.
      const over = Math.min(Math.max(0, n.queue.length - MAX_QUEUE), n.index);
      n.queue = n.queue.slice(over, over + MAX_QUEUE); n.index -= over;
      if (wasEmpty) goto(0, false);
      return n;
    }
    case "report":
      if (!isPlayer || current(s)?.qid !== cmd.qid) return s;
      n.durationMs = num(cmd.durationMs, 0, 864e5) || n.durationMs; n.positionMs = num(cmd.ms, 0, n.durationMs || 864e5); n.fails = 0; n.waiting = false; return n;
    case "here": {
      if (s.playing && s.activeId && !isPlayer) return s;
      let i = n.queue.findIndex((t) => t.qid === cmd.qid);
      if (i < 0) {
        const add = cleanTracks([cmd.track]);
        if (!add.length) return s;
        i = n.queue.length ? n.index + 1 : 0;
        n.queue = [...n.queue.slice(0, i), ...add, ...n.queue.slice(i)];
        if (n.queue.length > MAX_QUEUE) { if (i > 0) { n.queue = n.queue.slice(1); i--; } else n.queue = n.queue.slice(0, MAX_QUEUE); }
      }
      // The cue stays as it is: this follows the music, it does not steer it.
      n.index = i; n.activeId = from; n.playing = cmd.playing !== false; n.waiting = false; n.fails = 0;
      n.durationMs = num(cmd.durationMs, 0, 864e5) || n.queue[i].durationMs; n.positionMs = num(cmd.ms, 0, n.durationMs || 864e5); return n;
    }
    case "ended": case "failed": {
      if (!isPlayer || current(s)?.qid !== cmd.qid) return s;
      if (cmd.type === "failed" && ++n.fails >= 5) { n.playing = false; return n; }
      if (cmd.type === "ended" && n.repeat === "one") goto(n.index);
      else if (n.index + 1 < n.queue.length) goto(n.index + 1);
      else if (n.repeat === "all") goto(0);
      else { n.playing = false; n.positionMs = 0; }
      return n;
    }
    default: return s;
  }
}

/** The same files in a mixed order that stays the same for one seed. */
export function mixed<T extends { id: string }>(files: T[], seed: string) {
  const key = (x: string) => { let h = 2166136261; for (const c of seed + x) h = Math.imul(h ^ c.charCodeAt(0), 16777619); return h >>> 0; };
  return files.map((f) => [key(f.id), f] as const).sort((a, b) => a[0] - b[0]).map((x) => x[1]);
}
/** The files that follow `id` in the library, going round to the start, without those already queued. */
export function afterQueue<T extends { id: string }>(files: T[], id: string, queued: Set<string>) {
  const i = files.findIndex((x) => x.id === id) + 1;
  return [...files.slice(i), ...files.slice(0, i)].filter((x) => !queued.has(x.id));
}
