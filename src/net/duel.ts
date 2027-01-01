/**
 * src/net/duel.ts — a friend duel's connection: joins the room of a share link on the room server
 * (server/src/index.js) and keeps track of who is there and who is ready. The jets' states pass
 * through it untouched, between the sim worker and the other browser.
 */

/** The room server (Cloudflare builds it from server/ on every push to main). Empty: no duels. */
export const DUEL_SERVER: string = (import.meta.env?.VITE_DUEL_SERVER as string | undefined) ?? 'https://marut.chiragveerwani.workers.dev';
/** Whether the menu offers the duel. Off until one has been played through the live server; /play/#duel=new opens it meanwhile. */
export const DUEL_IN_MENU: boolean = import.meta.env?.VITE_DUEL_SERVER !== undefined;
/** The link that makes a new room. */
export const NEW_DUEL_HASH = '#duel=new';

const CODE = /^[a-z0-9]{8,16}$/;
/** The room in a game link's hash (#duel=...). */
export function duelCodeOf(hash: string): string | undefined {
  const code = /^#duel=(.*)$/.exec(hash)?.[1];
  return code && CODE.test(code) ? code : undefined;
}

/** A room nobody will guess: 10 letters and digits, without the ones that look alike. */
export function newDuelCode(): string {
  const abc = 'abcdefghjkmnpqrstuvwxyz23456789';
  return Array.from(crypto.getRandomValues(new Uint8Array(10)), (b) => abc[b % abc.length]).join('');
}

/** Why a connection is over. */
export type DuelEnd = 'full' | 'elsewhere' | 'lost';

export interface DuelHandlers {
  /** The friend is here (`true`), or has gone. */
  onPeer(here: boolean): void;
  /** Both pressed Start: the fight is on. */
  onBothReady(): void;
  /** The friend asks for another fight. */
  onRematchAsked(): void;
  /** A state from the friend's jet, for the sim worker. */
  onState(msg: unknown): void;
  onEnd(why: DuelEnd): void;
}

/** The part of WebSocket used here. */
export type DuelSocket = Pick<WebSocket, 'send' | 'close' | 'readyState' | 'onmessage' | 'onclose'>;

const PING_MS = 25000;

export class DuelSession {
  side: 0 | 1 = 0;
  peerHere = false;
  /** The fight being loaded or flown, from 1; both browsers count the same. */
  private round = 0;
  private ready = false;
  private peerReady = 0;
  private over = false;
  private readonly socket: DuelSocket;
  private readonly ping: ReturnType<typeof setInterval>;

  constructor(readonly code: string, private readonly on: DuelHandlers, connect: () => DuelSocket) {
    this.socket = connect();
    this.socket.onmessage = (e) => this.hear(String(e.data));
    this.socket.onclose = (e) => this.end(e.code === 4001 ? 'full' : e.code === 4002 ? 'elsewhere' : 'lost');
    // Something on the way may drop a silent connection while you wait for your friend.
    this.ping = setInterval(() => {
      if (this.socket.readyState === 1) this.socket.send('ping');
    }, PING_MS);
  }

  /** A new fight is being loaded. */
  nextRound(): void {
    this.round++;
    this.ready = false;
  }

  /** This player pressed Start. */
  sayReady(): void {
    this.ready = true;
    this.say({ k: 'ready', n: this.round });
    this.checkReady();
  }

  askRematch(): void {
    this.say({ k: 'again' });
  }

  sendState(msg: object): void {
    if (this.peerHere) this.say({ ...msg, n: this.round });
  }

  close(): void {
    this.over = true;
    clearInterval(this.ping);
    this.socket.close();
  }

  private say(m: object): void {
    if (this.socket.readyState === 1) this.socket.send(JSON.stringify(m));
  }

  private end(why: DuelEnd): void {
    if (this.over) return;
    this.over = true;
    clearInterval(this.ping);
    this.on.onEnd(why);
  }

  private setPeer(here: boolean): void {
    this.peerHere = here;
    // Whoever comes (back) starts counting at the first fight.
    this.round = 0;
    this.ready = false;
    this.peerReady = 0;
    this.on.onPeer(here);
  }

  private checkReady(): void {
    if (this.ready && this.peerReady === this.round) this.on.onBothReady();
  }

  private hear(text: string): void {
    if (this.over || text === 'pong') return;
    let m: { k?: unknown; side?: unknown; peer?: unknown; here?: unknown; n?: unknown } | null;
    try {
      m = JSON.parse(text);
    } catch {
      return;
    }
    if (typeof m !== 'object' || m === null) return;
    switch (m.k) {
      case 'hi':
        this.side = m.side === 1 ? 1 : 0;
        this.setPeer(m.peer === true);
        break;
      case 'peer':
        this.setPeer(m.here === true);
        break;
      case 'ready':
        if (typeof m.n !== 'number') break;
        this.peerReady = m.n;
        this.checkReady();
        break;
      case 'again':
        this.on.onRematchAsked();
        break;
      case 's':
        // (A late state from the last fight is dropped.)
        if (m.n === this.round) this.on.onState(m);
        break;
    }
  }
}

const TAB_KEY = 'tejas.duelTab';
/** This tab's id: a reload takes the same seat in the room. */
function tabId(): string {
  try {
    const had = sessionStorage.getItem(TAB_KEY);
    if (had) return had;
    const id = newDuelCode();
    sessionStorage.setItem(TAB_KEY, id);
    return id;
  } catch {
    return newDuelCode();
  }
}

export function joinDuel(code: string, on: DuelHandlers): DuelSession {
  return new DuelSession(code, on, () => new WebSocket(`${DUEL_SERVER.replace(/^http/, 'ws').replace(/\/$/, '')}/duel/${code}?p=${tabId()}`));
}
