import type { Item } from "../shared/player";
import { mine, native } from "./files";

type Hooks = { playing(): void; paused(): void; ended(): void; /** final: the owner does not allow it, so trying again is pointless. */ failed(final: boolean): void };
export interface Player { load(t: Item, ms: number, play: boolean): void; play(): void; pause(): void; seek(ms: number): void; volume(v: number): void; readonly ms: number; readonly durationMs: number }

const scripts = new Map<string, Promise<void>>();
const script = (src: string) => {
  let p = scripts.get(src);
  if (!p) scripts.set(src, (p = new Promise<void>((ok, bad) => { const s = document.createElement("script"); s.src = src; s.onload = () => ok(); s.onerror = () => { scripts.delete(src); bad(new Error("blocked")); }; document.head.appendChild(s); })));
  return p;
};

/** YouTube's own player, unmodified, as its terms require. */
export async function youtube(host: HTMLElement, on: Hooks): Promise<Player> {
  const w = window as any;
  if (!w.YT?.Player) await new Promise<void>((ok, bad) => { const prev = w.onYouTubeIframeAPIReady; w.onYouTubeIframeAPIReady = () => { prev?.(); ok(); }; script("https://www.youtube.com/iframe_api").catch(bad); });
  const el = document.createElement("div"); host.replaceChildren(el);
  const p: any = await new Promise((ok) => {
    const x = new w.YT.Player(el, {
      width: "100%", height: "100%", playerVars: { playsinline: 1, rel: 0, origin: location.origin },
      events: { onReady: () => ok(x), onError: (e: any) => on.failed([2, 100, 101, 150].includes(e.data)), onStateChange: (e: any) => { if (e.data === 1) on.playing(); else if (e.data === 2) on.paused(); else if (e.data === 0) on.ended(); } },
    });
  });
  return {
    load: (t, ms, play) => p[play ? "loadVideoById" : "cueVideoById"]({ videoId: t.id.slice(3), startSeconds: ms / 1000 }),
    play: () => p.playVideo(), pause: () => p.pauseVideo(), seek: (ms) => p.seekTo(ms / 1000, true), volume: (v) => p.setVolume(v),
    get ms() { return (p.getCurrentTime?.() ?? 0) * 1000; }, get durationMs() { return (p.getDuration?.() ?? 0) * 1000; },
  };
}

/** SoundCloud's own widget. */
export async function soundcloud(host: HTMLElement, on: Hooks): Promise<Player> {
  await script("https://w.soundcloud.com/player/api.js");
  const SC = (window as any).SC, frame = document.createElement("iframe");
  frame.allow = "autoplay; encrypted-media"; frame.title = "SoundCloud player";
  let pos = 0, dur = 0, vol = 80, wid: any, turn = 0;
  const opts = "color=%23f28a62&show_comments=false&show_reposts=false&hide_related=true&visual=true";
  return {
    load(t, ms, play) {
      const mine = ++turn; pos = ms; dur = t.durationMs;
      const ready = () => {
        if (mine !== turn) return;
        wid.setVolume(vol); wid.getDuration((d: number) => { if (mine === turn) dur = d; });
        if (play) wid.play();
        if (ms > 1500) { const f = () => { wid.unbind(SC.Widget.Events.PLAY); bindPlay(); on.playing(); wid.seekTo(ms); }; wid.unbind(SC.Widget.Events.PLAY); wid.bind(SC.Widget.Events.PLAY, f); }
      };
      const bindPlay = () => wid.bind(SC.Widget.Events.PLAY, () => on.playing());
      if (!wid) {
        frame.src = `https://w.soundcloud.com/player/?url=${encodeURIComponent(t.url)}&${opts}`; host.replaceChildren(frame);
        wid = SC.Widget(frame); const E = SC.Widget.Events; let first = true;
        wid.bind(E.READY, () => { if (first) { first = false; ready(); } });
        bindPlay(); wid.bind(E.PAUSE, () => on.paused()); wid.bind(E.FINISH, () => on.ended()); wid.bind(E.ERROR, () => on.failed(false));
        wid.bind(E.PLAY_PROGRESS, (e: any) => { pos = e.currentPosition; });
      } else wid.load(t.url, { visual: true, show_comments: false, hide_related: true, callback: ready });
    },
    play: () => wid?.play(), pause: () => wid?.pause(), seek: (ms) => { pos = ms; wid?.seekTo(ms); }, volume: (v) => { vol = v; wid?.setVolume(v); },
    get ms() { return pos; }, get durationMs() { return dur; },
  };
}

/** Songs stored on this device: the Android app's own player (which keeps going in the background), or an audio element on Windows. */
export async function myFiles(_host: HTMLElement, on: Hooks): Promise<Player> {
  if (native) {
    let ms = 0, dur = 0, at = 0, going = false, vol = 80, turn = 0, heldAt = 0;
    // The app may still be finishing what it did behind a locked screen when a pause reaches it. Until it reports
    // silence, a "playing" from it is old news, not someone pressing play: ask again rather than start the music.
    const hold = () => { heldAt = performance.now(); native!.send({ t: "pause" }); };
    native.on((m) => {
      if (m.t !== "state" || m.turn !== turn) return;
      if (heldAt) { if (!m.playing) heldAt = 0; else if (performance.now() - heldAt < 15_000) { native!.send({ t: "pause" }); return; } else heldAt = 0; }
      ms = m.ms; dur = m.durationMs || dur; at = performance.now(); const was = going; going = m.playing;
      if (m.ended) on.ended(); else if (m.error) on.failed(false); else if (going && !was) on.playing(); else if (!going && was && !m.buffering) on.paused();
    });
    return {
      load(t, from, play) { const uri = mine.uri(t.id); turn++; going = false; heldAt = play ? 0 : performance.now(); ms = from; dur = t.durationMs; at = performance.now(); if (!uri) return void setTimeout(() => on.failed(true)); native!.send({ t: "load", turn, uri, ms: from, play, title: t.title, artist: t.artist }); native!.send({ t: "volume", value: vol }); },
      play: () => { heldAt = 0; native!.send({ t: "play" }); }, pause: hold, seek: (v) => { ms = v; at = performance.now(); native!.send({ t: "seek", ms: v }); }, volume: (v) => { vol = v; native!.send({ t: "volume", value: v }); },
      get ms() { return going ? ms + performance.now() - at : ms; }, get durationMs() { return dur; },
    };
  }
  const a = new Audio(); a.preload = "auto"; let swapping = false;
  a.onplaying = () => { swapping = false; on.playing(); }; a.onpause = () => { if (!swapping && !a.ended) on.paused(); }; a.onended = () => on.ended(); a.onerror = () => { if (a.getAttribute("src")) on.failed(false); };
  return {
    load(t, from, play) { const uri = mine.uri(t.id); if (!uri) return void setTimeout(() => on.failed(true)); swapping = true; a.src = uri; a.currentTime = from / 1000; if (play) a.play().catch(() => {}); },
    play: () => void a.play().catch(() => {}), pause: () => a.pause(), seek: (v) => { a.currentTime = v / 1000; }, volume: (v) => { a.volume = v / 100; },
    get ms() { return a.currentTime * 1000; }, get durationMs() { return Number.isFinite(a.duration) ? a.duration * 1000 : 0; },
  };
}
