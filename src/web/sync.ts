import { type Cmd, type Device, type State, initial, reduce } from "../shared/player";

const store = (k: string, v?: string) => { if (v !== undefined) localStorage.setItem(k, v); return localStorage.getItem(k); };
export const session = {
  get token() { return store("saaj.token"); }, get email() { return store("saaj.email") ?? ""; },
  set(token: string, email: string) { store("saaj.token", token); store("saaj.email", email); },
  clear() { localStorage.removeItem("saaj.token"); localStorage.removeItem("saaj.email"); },
};
export async function api<T = any>(path: string, data?: unknown, method = data === undefined ? "GET" : "POST"): Promise<T> {
  let r: Response;
  try {
    r = await fetch(`/api${path}`, { method, keepalive: path === "/plays", headers: { "content-type": "application/json", ...(session.token ? { authorization: `Bearer ${session.token}` } : {}) }, body: data === undefined ? undefined : JSON.stringify(data) });
  } catch { throw new Error("Can't reach Saaj. Check your connection."); }
  const j: any = await r.json().catch(() => ({ error: "Saaj sent an answer this app can't read." }));
  if (r.status === 401 && session.token) { session.clear(); sync.stop(); location.reload(); }
  if (!r.ok) throw new Error(j.error ?? "That didn't work. Try again.");
  return j;
}

const ua = navigator.userAgent, shell = (window as any).saajShell as Device["kind"] | undefined;
const kind: Device["kind"] = shell ?? "web";
const system = /Android/.test(ua) ? "Android" : /iPhone|iPad/.test(ua) ? "iPhone" : /Windows/.test(ua) ? "Windows" : /Mac/.test(ua) ? "Mac" : "Computer";
const id = sessionStorage.getItem("saaj.device") ?? crypto.randomUUID();
sessionStorage.setItem("saaj.device", id);

export type Snapshot = { state: State; devices: Device[]; online: boolean; offset: number };
class Sync {
  snap: Snapshot = { state: initial(), devices: [], online: false, offset: 0 };
  private subs = new Set<() => void>(); private ws?: WebSocket; private tries = 0; private timer = 0; private beat = 0; private stopped = true;
  readonly deviceId = id;
  get name() { return store("saaj.device-name") || (shell ? `${system} app` : `${system} browser`); }
  rename(n: string) { store("saaj.device-name", n.trim().slice(0, 40)); this.hello(); }
  now = () => Date.now() + this.snap.offset;
  subscribe = (f: () => void) => { this.subs.add(f); return () => void this.subs.delete(f); };
  get = () => this.snap;
  private set(p: Partial<Snapshot>) { this.snap = { ...this.snap, ...p }; this.subs.forEach((f) => f()); }
  private hello() { this.raw({ type: "hello", device: { id, name: this.name, kind } }); }
  private raw(m: unknown) { if (this.ws?.readyState !== 1) return false; this.ws.send(JSON.stringify(m)); return true; }

  start() { if (this.stopped) { this.stopped = false; this.open(); addEventListener("online", this.retry); } }
  stop() { this.stopped = true; clearTimeout(this.timer); clearInterval(this.beat); removeEventListener("online", this.retry); this.ws?.close(); }
  private retry = () => { if (!this.snap.online) { clearTimeout(this.timer); this.ws?.close(); this.open(); } };
  /** Drops a connection that may have gone stale while the app was frozen, and starts a new one. */
  renew() { if (this.stopped) return; clearTimeout(this.timer); const old = this.ws; this.ws = undefined; old?.close(); this.set({ online: false }); this.open(); }
  private open() {
    const ws = new WebSocket(`${location.origin.replace(/^http/, "ws")}/api/ws`, ["saaj", session.token ?? ""]);
    this.ws = ws;
    let heard = Date.now();
    ws.onopen = () => {
      this.tries = 0; this.hello(); clearInterval(this.beat);
      this.beat = window.setInterval(() => { if (Date.now() - heard > 50_000) ws.close(); else if (ws.readyState === 1) ws.send("ping"); }, 20_000);
    };
    ws.onmessage = (e) => {
      heard = Date.now();
      if (e.data === "pong") return;
      const m = JSON.parse(e.data);
      this.set({ state: m.state, devices: m.devices, online: true, offset: m.now - Date.now() });
    };
    ws.onclose = (e) => {
      if (this.ws !== ws) return;
      clearInterval(this.beat); this.set({ online: false });
      if (e.code === 4001) { session.clear(); location.reload(); return; }
      if (!this.stopped) this.timer = window.setTimeout(() => this.open(), Math.min(15_000, 500 * 2 ** this.tries++) * (0.7 + Math.random() * 0.6));
    };
  }
  send(cmd: Cmd) {
    if (!this.raw(cmd)) return false;
    // Show simple changes at once; the server's answer follows and wins.
    if (["play", "pause", "seek", "volume", "repeat"].includes(cmd.type)) this.set({ state: { ...reduce(this.snap.state, cmd, id, this.now()), cue: this.snap.state.cue } });
    return true;
  }
}
export const sync = new Sync();
