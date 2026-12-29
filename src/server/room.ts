import { DurableObject } from "cloudflare:workers";
import { type Cmd, type Device, initial, reduce, type State } from "../shared/player";
import type { Env } from "./env";

const GRACE_MS = 20_000;
type Attached = { device?: Device; session: string };

/** One room per account: it owns the queue and tells every signed-in device what is playing. */
export class PlayerRoom extends DurableObject<Env> {
  private state: State;
  /** Who last asked for music, in case the device meant to play it turns out to be closing. */
  private asked = { id: "", at: 0 };
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.state = ctx.storage.kv.get<State>("state") ?? initial();
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
  }

  async fetch(req: Request) {
    const { 0: client, 1: server } = new WebSocketPair();
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({ session: req.headers.get("x-session") ?? "" } satisfies Attached);
    return new Response(null, { status: 101, webSocket: client, headers: { "sec-websocket-protocol": "saaj" } });
  }

  webSocketMessage(ws: WebSocket, raw: string | ArrayBuffer) {
    if (typeof raw !== "string" || raw.length > 400_000) return ws.close(1009, "Too large");
    let m: any;
    try { m = JSON.parse(raw); } catch { return; }
    const att = ws.deserializeAttachment() as Attached;
    if (m?.type === "hello") {
      const d = m.device;
      if (typeof d?.id !== "string" || !d.id) return;
      att.device = { id: d.id.slice(0, 40), name: String(d.name ?? "Device").slice(0, 40), kind: ["windows", "android", "iphone"].includes(d.kind) ? d.kind : "web" };
      ws.serializeAttachment(att);
      return this.broadcast();
    }
    if (!att.device || typeof m?.type !== "string") return;
    let cmd = m as Cmd;
    const online = this.devices();
    if (cmd.type === "transfer" && !online.some((d) => d.id === (cmd as any).deviceId)) return;
    // Pressing play when the last player has gone offline plays here instead.
    if (this.state.activeId && !online.some((d) => d.id === this.state.activeId) && ["play", "set", "jump", "next", "prev"].includes(cmd.type)) this.state = { ...this.state, activeId: null };
    const next = reduce(this.state, cmd, att.device.id, Date.now());
    if (next === this.state) return;
    if (["play", "set", "jump", "next", "prev"].includes(cmd.type)) this.asked = { id: att.device.id, at: Date.now() };
    this.save(next);
    this.broadcast();
  }

  async webSocketClose(ws: WebSocket) {
    const id = (ws.deserializeAttachment() as Attached | null)?.device?.id;
    this.broadcast(ws);
    if (id && id === this.state.activeId && this.state.playing && !this.devices(ws).some((d) => d.id === id)) {
      // Saaj was closed and reopened quickly: the old window never started this song, so play it where it was asked for.
      const { id: asker, at } = this.asked;
      if (this.state.waiting && asker !== id && Date.now() - at < 10_000 && this.devices(ws).some((d) => d.id === asker)) {
        this.save(reduce(this.state, { type: "transfer", deviceId: asker }, asker, Date.now()));
        return this.broadcast(ws);
      }
      this.ctx.storage.kv.put("lost", { id, at: Date.now() });
      await this.ctx.storage.setAlarm(Date.now() + GRACE_MS);
    }
  }
  webSocketError(ws: WebSocket) { return this.webSocketClose(ws); }

  /** A short signal drop keeps the music going; a device that stays gone pauses the queue where it left off. */
  alarm() {
    const lost = this.ctx.storage.kv.get<{ id: string; at: number }>("lost");
    // Someone who pressed pause in the meantime already stopped it; keep the device, so it learns of that when it returns.
    if (!lost || !this.state.playing || lost.id !== this.state.activeId || this.devices().some((d) => d.id === lost.id)) return;
    this.save({ ...reduce(this.state, { type: "pause" }, "", lost.at), activeId: null });
    this.broadcast();
  }

  signOut(session: string) {
    for (const ws of this.ctx.getWebSockets()) if ((ws.deserializeAttachment() as Attached).session === session) ws.close(4001, "Signed out");
  }

  private save(s: State) { this.ctx.storage.kv.put("state", s); this.state = s; }
  private devices(except?: WebSocket): Device[] {
    const m = new Map<string, Device>();
    for (const ws of this.ctx.getWebSockets()) {
      const d = ws !== except && ws.readyState === 1 ? (ws.deserializeAttachment() as Attached).device : undefined;
      if (d) m.set(d.id, d);
    }
    return [...m.values()];
  }
  private broadcast(except?: WebSocket) {
    const msg = JSON.stringify({ state: this.state, devices: this.devices(except), now: Date.now() });
    for (const ws of this.ctx.getWebSockets()) if (ws !== except && (ws.deserializeAttachment() as Attached).device) try { ws.send(msg); } catch { /* closing */ }
  }
}
