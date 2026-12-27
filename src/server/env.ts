import type { PlayerRoom } from "./room";
export type Env = { DB: D1Database; ROOMS: DurableObjectNamespace<PlayerRoom>; ASSETS: Fetcher; YOUTUBE_API_KEY?: string; SOUNDCLOUD_CLIENT_ID?: string; SOUNDCLOUD_CLIENT_SECRET?: string };
