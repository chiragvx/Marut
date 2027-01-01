/**
 * The friend-duel room server (Cloudflare Workers + Durable Objects): one room per share link, two
 * players to a room. It only passes messages between the two browsers; the game runs in them
 * (src/net/duel.ts, src/core/remotePlayer.ts). Nothing is stored.
 *
 *   wss://<server>/duel/<code>?p=<tab>     `tab`: the browser tab's own id, so a reload takes its seat back
 *   server -> client: {"k":"hi","side":0|1,"peer":bool}  once, on joining
 *                     {"k":"peer","here":bool}           the other player came or went
 *   close 4001: the room already has two players. 4002: the same tab joined again.
 */
import { DurableObject } from 'cloudflare:workers';

const CODE = /^\/duel\/([a-z0-9]{8,16})$/;
/** Browsers may connect from the game's own pages and a developer's machine. */
const ORIGIN = /^(https:\/\/marut-nu\.vercel\.app|https:\/\/marut-[a-z0-9-]+\.vercel\.app|http:\/\/(localhost|127\.0\.0\.1)(:\d+)?)$/;
const MAX_MESSAGE_CHARS = 8192;
/** The game sends about 20 a second. */
const MAX_MESSAGES_PER_SEC = 60;

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === '/') return new Response('Marut duel server: OK');
    const code = CODE.exec(url.pathname)?.[1];
    if (!code) return new Response('Not found', { status: 404 });
    if (request.headers.get('Upgrade') !== 'websocket') return new Response('Expected a WebSocket', { status: 426 });
    if (!ORIGIN.test(request.headers.get('Origin') ?? '')) return new Response('Forbidden', { status: 403 });
    return env.ROOMS.get(env.ROOMS.idFromName(code)).fetch(request);
  },
};

export class DuelRoom extends DurableObject {
  /** Messages in the current second, by side. */
  rate = [{ sec: 0, n: 0 }, { sec: 0, n: 0 }];

  constructor(ctx, env) {
    super(ctx, env);
    // Keep-alives are answered without waking the room, so waiting for a friend costs nothing.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  }

  /** The joined players' open sockets, by side. */
  players() {
    const out = [undefined, undefined];
    for (const ws of this.ctx.getWebSockets()) {
      const side = ws.deserializeAttachment()?.side;
      if (ws.readyState === WebSocket.OPEN && side !== undefined) out[side] = ws;
    }
    return out;
  }

  async fetch(request) {
    const { 0: client, 1: server } = new WebSocketPair();
    const tab = (new URL(request.url).searchParams.get('p') ?? '').slice(0, 40);
    for (const ws of this.players()) {
      if (!ws || !tab || ws.deserializeAttachment().tab !== tab) continue;
      this.leave(ws);
      ws.close(4002, 'joined again');
    }
    const players = this.players();
    const side = players.indexOf(undefined);
    if (side < 0) {
      // Accepted only to say why: a refused upgrade gives the browser no reason.
      server.accept();
      server.close(4001, 'room full');
      return new Response(null, { status: 101, webSocket: client });
    }
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({ side, tab });
    const other = players[1 - side];
    server.send(JSON.stringify({ k: 'hi', side, peer: !!other }));
    other?.send(JSON.stringify({ k: 'peer', here: true }));
    return new Response(null, { status: 101, webSocket: client });
  }

  webSocketMessage(ws, message) {
    const side = ws.deserializeAttachment()?.side;
    if (side === undefined) return;
    const r = this.rate[side];
    const sec = Math.floor(Date.now() / 1000);
    if (r.sec !== sec) {
      r.sec = sec;
      r.n = 0;
    }
    if (typeof message !== 'string' || message.length > MAX_MESSAGE_CHARS || ++r.n > MAX_MESSAGES_PER_SEC) {
      this.leave(ws);
      ws.close(1008, 'too much');
      return;
    }
    this.players()[1 - side]?.send(message);
  }

  webSocketClose(ws) {
    this.leave(ws);
  }

  webSocketError(ws) {
    this.leave(ws);
  }

  /** Frees the player's seat and tells the other one, once. */
  leave(ws) {
    const side = ws.deserializeAttachment()?.side;
    if (side === undefined) return;
    ws.serializeAttachment({});
    this.players()[1 - side]?.send(JSON.stringify({ k: 'peer', here: false }));
  }
}
