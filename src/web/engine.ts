import { afterQueue, current, mixed, position, type Track } from "../shared/player";
import { mine, native, shell } from "./files";
import { type Player, myFiles, soundcloud, youtube } from "./players";
import { api, session, sync } from "./sync";

export const prefs = {
  get adventure() { return Number(localStorage.getItem("saaj.adventure") ?? 40); }, set adventure(v) { localStorage.setItem("saaj.adventure", String(v)); },
  /** The small player's video: a tile, or as wide as the player. */
  get bigVideo() { return localStorage.getItem("saaj.video") === "big"; }, set bigVideo(v) { localStorage.setItem("saaj.video", v ? "big" : "small"); },
  /** Leaving the app during an online song carries on with the listener's own files. */
  get carryOn() { return localStorage.getItem("saaj.carry-on") !== "off"; }, set carryOn(v) { localStorage.setItem("saaj.carry-on", v ? "on" : "off"); },
  /** Private listening: nothing played on this device is remembered or changes suggestions. */
  get incognito() { return localStorage.getItem("saaj.private") === "on"; }, set incognito(v) { localStorage.setItem("saaj.private", v ? "on" : "off"); },
  get endless() { return localStorage.getItem("saaj.endless") !== "off"; }, set endless(v) { localStorage.setItem("saaj.endless", v ? "on" : "off"); },
};

const RESUME_MS = 10 * 60_000, LOOSE = "file:";
/** Pauses the music after a while, wherever it is playing. */
let sleepAt = 0;
export const sleep = {
  get left() { return sleepAt ? Math.max(1, Math.ceil((sleepAt - Date.now()) / 60_000)) : 0; },
  // The phone apps get it too, for when this page is frozen or closed.
  set(minutes: number) { sleepAt = minutes ? Date.now() + minutes * 60_000 : 0; native?.send({ t: "sleep", ms: minutes * 60_000 }); },
};

/** Makes this device's player follow the shared state whenever this is the device that should be playing. */
export function startEngine(hosts: Record<Track["source"], HTMLElement>, onBlocked: (b: boolean) => void, say: (s: string) => void) {
  const made: Partial<Record<Track["source"], Promise<Player>>> = {};
  let live: Player | undefined, qid = "", trackId = "", cue = -1, wanted: boolean | null = null, volume = -1;
  let sounding = false, loadedAt = 0, heardMs = 0, last = performance.now(), filled = "", reported = 0, seenMs = 0, movedAt = 0, retried = "";

  const flush = () => { if (trackId && heardMs > 2000 && !prefs.incognito) api("/plays", { trackId, listenedMs: heardMs, durationMs: live?.durationMs ?? 0 }).catch(() => {}); heardMs = 0; };
  const report = () => { reported = performance.now(); if (live && qid) sync.send({ type: "report", qid, ms: live.ms, durationMs: live.durationMs }); };
  const hooks = (src: Track["source"]) => {
    const ours = () => !!qid && trackId.startsWith(src);
    return {
      playing() { if (!ours()) return; sounding = true; onBlocked(false); if (!sync.snap.state.playing && wanted === false && performance.now() - loadedAt > 1500) sync.send({ type: "play" }); report(); },
      paused() {
        if (!ours()) return; sounding = false;
        const nearEnd = live && live.durationMs - live.ms < 1500;
        // Someone used the pause button inside the player itself.
        if (!wanted || nearEnd || performance.now() - loadedAt <= 1500) return;
        const stop = () => { wanted = false; sync.send({ type: "pause", qid }); };
        // iOS pauses a video a moment before it says Saaj is being hidden. That is not someone pressing pause, and leaving is dealt with in onHide.
        if (shell !== "iphone" || src === "me") return stop();
        const q = qid; setTimeout(() => { if (!document.hidden && !sounding && wanted && qid === q) stop(); }, 500);
      },
      ended() { if (ours()) { sounding = false; if (src === "sc" && live && live.durationMs - live.ms > 10_000) say("SoundCloud only offers a preview of that song."); const q = qid; flush(); if (away() && nextSource() !== "me") void skipToMine(); else sync.send({ type: "ended", qid: q }); } },
      failed(final: boolean) {
        if (!ours()) return;
        const s = sync.snap.state, t = current(s);
        // A passing hiccup: load the song once more where it stopped before giving up on it.
        if (!final && live && t?.qid === qid && retried !== qid) { retried = qid; loadedAt = performance.now(); live.load(t, seenMs || position(s, sync.now()), s.playing); return; }
        { sounding = false; say(`${current(sync.snap.state)?.title ?? "That song"} ${src === "me" && !mine.uri(trackId) ? "is on another device" : "can't be played here"}, so Saaj skipped it.`); sync.send({ type: "failed", qid }); } },
    };
  };
  /** On a phone, YouTube and SoundCloud players only run while Saaj is on screen; your own files carry on without it. */
  const away = () => !!native && document.hidden;
  /** Newer iPhone apps keep their own line to the account while hidden, so this page, asleep or not, leaves the music to them. */
  const ownLink = shell === "iphone" && !!(window as any).saajLink;
  let given = false; const handedOver = () => given && document.hidden;
  const nextSource = () => { const s = sync.snap.state; return s.repeat === "one" ? current(s)?.source : s.queue[s.index + 1]?.source; };
  async function skipToMine() {
    const s = sync.snap.state, t = s.queue.slice(s.index + 1).find((x) => x.source === "me" && mine.uri(x.id));
    if (t) return void sync.send({ type: "jump", qid: t.qid });
    const cur = current(s);
    const r = cur && (await api(`/radio?${new URLSearchParams({ seed: cur.id, mine: "1", exclude: cur.id })}`).catch(() => null));
    const found = (r?.tracks ?? []).filter((x: Track) => mine.uri(x.id)), more = found.length ? found : cur ? mixed(mine.get().tracks, cur.qid).slice(0, 20) : [];
    if (!more.length) return void sync.send({ type: "pause" });
    sync.send({ type: "playNext", tracks: more }); sync.send({ type: "next" });
  }
  const forward = () => (away() && nextSource() !== "me" ? void skipToMine() : void sync.send({ type: "next" }));
  let left: { qid: string; ms: number; at: number } | null = null, told = false;
  /** Your files to play when an online song has to stop: queued ones first, then the rest in a mixed order. */
  const standIns = () => {
    const s = sync.snap.state, cur = current(s); if (!prefs.carryOn || !cur || !s.playing || cur.source === "me" || s.activeId !== sync.deviceId) return [];
    const queued = s.queue.slice(s.index + 1).filter((x) => x.source === "me" && mine.uri(x.id)), ids = new Set(queued.map((x) => x.id));
    return [...queued.map((x) => ({ qid: x.qid, track: x as Track })), ...mixed(mine.get().tracks, cur.qid).filter((x) => !ids.has(x.id)).map((x) => ({ qid: LOOSE + x.id, track: x }))].slice(0, 60);
  };
  /** Leaving the app pauses YouTube and SoundCloud, and your own files take over if there are any. Otherwise coming back within a few minutes carries on from the same moment. */
  const onHide = () => {
    const s = sync.snap.state;
    given = false;
    if (away()) { given = ownLink && s.activeId === sync.deviceId && s.playing && (current(s)?.source === "me" || standIns().length > 0); if (qid && !trackId.startsWith("me") && s.playing) {
      const next = standIns();
      if (next.length && shell !== "iphone") {
        live?.pause(); wanted = false;
        if (next[0].qid.startsWith(LOOSE)) { sync.send({ type: "playNext", tracks: next.slice(0, 20).map((x) => x.track) }); sync.send({ type: "next" }); } else sync.send({ type: "jump", qid: next[0].qid });
        return;
      }
      // The iPhone app starts the first of these itself, because iOS may freeze this page at once.
      if (!next.length) left = { qid, ms: live?.ms || position(s, sync.now()), at: Date.now() };
      live?.pause(); wanted = false; if (!given) sync.send({ type: "pause", qid });
    } return; }
    const was = left; left = null;
    if (!native || !was || Date.now() - was.at > RESUME_MS) return;
    sync.renew();
    const stop = sync.subscribe(() => {
      if (!sync.snap.online) return; stop();
      const z = sync.snap.state, other = z.activeId && z.activeId !== sync.deviceId;
      if (document.hidden || other || current(z)?.qid !== was.qid) return;
      if (!z.activeId) sync.send({ type: "transfer", deviceId: sync.deviceId });
      sync.send({ type: "seek", ms: was.ms }); sync.send({ type: "play" });
      if (!told) { told = true; say("YouTube and SoundCloud pause while Saaj is off screen."); }
    });
  };
  document.addEventListener("visibilitychange", onHide);
  let handed = "", standby = "[]", linked = "", known: unknown;
  /** iOS may freeze this page behind a locked screen, and Android closes it when the app is swiped away, so both apps are told in advance which of your files come next. */
  const handOver = () => {
    if (!native) return;
    const s = sync.snap.state, cur = current(s);
    if (ownLink) {
      const l = { t: "link", token: session.token ?? "", id: sync.deviceId, name: sync.name }, k = JSON.stringify(l); if (k !== linked) { linked = k; native.send(l); }
      const all = mine.get().tracks; if (all !== known) { known = all; native.send({ t: "ids", ids: Object.fromEntries(all.map((x) => [x.id, mine.uri(x.id)!])) }); }
    }
    if (shell === "iphone") { const items = standIns().map((x) => ({ qid: x.qid, id: x.track.id, uri: mine.uri(x.track.id)! })), from = items.length ? cur!.qid : "", m = JSON.stringify([from, items]); if (m !== standby) { standby = m; native.send({ t: "standby", items, from }); } }
    if (s.activeId !== sync.deviceId || cur?.source !== "me") return;
    const rest = s.repeat === "one" ? Array(20).fill(cur) : [...s.queue.slice(s.index + 1), ...(s.repeat === "all" ? s.queue.slice(0, s.index + 1) : [])];
    const items = rest.filter((x) => x.source === "me" && mine.uri(x.id)).slice(0, 60).map((x) => ({ qid: x.qid, id: x.id, uri: mine.uri(x.id)! }));
    // When the queue runs out behind a locked screen, carry on through the rest of the files here.
    if (prefs.endless && s.repeat === "off") items.push(...afterQueue(mine.get().tracks, cur.id, new Set(s.queue.map((x) => x.id))).slice(0, 60 - items.length).map((x) => ({ qid: LOOSE + x.id, id: x.id, uri: mine.uri(x.id)! })));
    const m = JSON.stringify({ qid: cur.qid, items });
    if (m !== handed) { handed = m; native.send({ t: "upnext", qid: cur.qid, id: cur.id, items }); }
  };
  /** Back on screen: bring the shared queue to the song the iPhone app moved on to, unless another device took over. */
  const catchUp = (m: { qid: string; ms: number; playing: boolean }) => {
    sync.renew(); handed = ""; standby = "";
    const stop = sync.subscribe(() => {
      if (!sync.snap.online) return; stop();
      const s = sync.snap.state, other = s.activeId && s.activeId !== sync.deviceId && s.playing;
      if (other) { native!.send({ t: "settled" }); native!.send({ t: "pause" }); return; }
      // Another device pressed pause while this page was asleep: catch up with the song, but stay paused. An online song is paused by leaving the app, so that does not count.
      const playing = m.playing && !(s.activeId === sync.deviceId && !s.playing && current(s)?.source === "me");
      if (s.activeId !== sync.deviceId) sync.send({ type: "transfer", deviceId: sync.deviceId });
      if (current(s)?.qid === m.qid && m.qid === qid) { sync.send({ type: playing ? "play" : "pause" }); sync.send({ type: "seek", ms: m.ms }); native!.send({ t: "settled" }); if (!playing) live?.pause(); }
      // The app already told the account where it is, and this page is only now loading that song.
      else if (current(s)?.qid === m.qid) { if (playing !== s.playing) sync.send({ type: playing ? "play" : "pause" }); if (!playing) { native!.send({ t: "settled" }); native!.send({ t: "pause" }); } }
      else {
        const extra = m.qid.startsWith(LOOSE) && mine.get().tracks.find((x) => LOOSE + x.id === m.qid);
        if (extra) { sync.send({ type: "playNext", tracks: [extra] }); sync.send({ type: "next" }); } else sync.send({ type: "jump", qid: m.qid });
        if (!playing) setTimeout(() => sync.send({ type: "pause" }), 1500);
      }
    });
  };
  const offNative = native?.on((m) => { if (m.t === "caught") return catchUp(m); if (m.t !== "button") return; if (m.name === "next") forward(); else if (m.name === "prev" || m.name === "play" || m.name === "pause") sync.send({ type: m.name }); });
  // Once this device's files are known, ask the app whether it kept playing after its screen was closed.
  let asked = false; const ask = () => { if (!asked && native && mine.get().tracks.length) { asked = true; native.send({ t: "ready" }); } };
  const offMine = mine.subscribe(() => { ask(); handOver(); });
  const media = navigator.mediaSession;
  const showMedia = (t: Track) => {
    if (!media || native || t.source !== "me") return;
    media.metadata = new MediaMetadata({ title: t.title, artist: t.artist, artwork: [{ src: "/cover.svg", type: "image/svg+xml" }] });
    const on = (k: MediaSessionAction, f: () => void) => media.setActionHandler(k, f);
    on("play", () => sync.send({ type: "play" })); on("pause", () => sync.send({ type: "pause" })); on("nexttrack", forward); on("previoustrack", () => sync.send({ type: "prev" }));
  };
  const release = () => { if (!qid) return; flush(); live?.pause(); live = undefined; qid = trackId = ""; wanted = null; cue = -1; sounding = false; onBlocked(false); };

  let busy = false, again = false;
  async function follow() {
    // Coming back, wait for the account's answer: what this page last knew is out of date.
    if (handedOver() || (ownLink && !sync.snap.online)) return;
    if (busy) { again = true; return; }
    busy = true;
    try {
      do {
        again = false;
        const s = sync.snap.state, t = current(s);
        if (s.activeId !== sync.deviceId || !t) { release(); continue; }
        // Another device may ask for an online song while this phone's screen is elsewhere; it cannot play unseen.
        if (away() && s.playing && t.source !== "me") { if (live && wanted) live.pause(); wanted = false; sync.send({ type: "pause", qid: t.qid }); continue; }
        if (t.qid !== qid) {
          // Nothing loads until play is pressed, so opening the app never starts a player by itself.
          if (!s.playing) { release(); continue; }
          release();
          const p = await (made[t.source] ??= { yt: youtube, sc: soundcloud, me: myFiles }[t.source](hosts[t.source], hooks(t.source)).catch((e) => { delete made[t.source]; throw e; }));
          const z = sync.snap.state, c = current(z);
          if (c?.qid !== t.qid || z.activeId !== sync.deviceId) { again = true; continue; }
          live = p; qid = t.qid; trackId = t.id; cue = z.cue; wanted = z.playing; volume = z.volume; loadedAt = performance.now(); seenMs = 0;
          showMedia(t); p.volume(z.volume); p.load(t, position(z, sync.now()), z.playing);
          continue;
        }
        if (!live) continue;
        if (s.volume !== volume) live.volume((volume = s.volume));
        if (s.cue !== cue) { cue = s.cue; live.seek(position(s, sync.now())); if (s.playing) live.play(); }
        if (s.playing !== wanted) { wanted = s.playing; if (wanted) { loadedAt = performance.now(); live.play(); } else live.pause(); }
      } while (again);
    } catch { onBlocked(true); } finally { busy = false; }
  }
  const tick = setInterval(() => {
    const now = performance.now(), s = sync.snap.state;
    if (sounding && now - movedAt < 2500) heardMs += Math.min(3000, now - last);
    last = now;
    if (sleepAt && Date.now() >= sleepAt) { sleepAt = 0; if (s.playing) { sync.send({ type: "pause" }); say("Sleep timer finished. Good night."); } }
    if (!live || s.activeId !== sync.deviceId || handedOver()) return;
    if (sounding && now - reported > 5000) report();
    if (wanted && !sounding && now - loadedAt > 5000 && live.ms < 500) onBlocked(true);
    // Stuck buffering mid-song: ask the player to fetch again from the same spot.
    if (Math.abs(live.ms - seenMs) > 200 || !wanted) { seenMs = live.ms; movedAt = now; }
    else if (seenMs > 500 && now - movedAt > 6000) { movedAt = now; live.seek(seenMs); live.play(); }
    const cur = current(s);
    if (cur && sounding && prefs.endless && s.repeat === "off" && s.queue.length - s.index < 5 && filled !== cur.qid) {
      filled = cur.qid;
      api(`/radio?${new URLSearchParams({ seed: cur.id, adventure: String(prefs.adventure), exclude: s.queue.slice(-60).map((x) => x.id).join(), ...(away() ? { mine: "1" } : {}) })}`)
        .then((r) => r.tracks.length && sync.send({ type: "add", tracks: r.tracks.slice(0, 12) })).catch(() => { filled = ""; });
    }
  }, 1000);
  const off = sync.subscribe(() => { handOver(); follow(); });
  addEventListener("pagehide", flush);
  ask(); follow();
  return { nudge: () => { loadedAt = performance.now(); if (live) live.play(); else follow(); }, stop() { clearInterval(tick); off(); offNative?.(); offMine(); document.removeEventListener("visibilitychange", onHide); release(); removeEventListener("pagehide", flush); } };
}
