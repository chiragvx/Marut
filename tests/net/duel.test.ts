/** tests/net/duel.test.ts — who is there and who is ready (src/net/duel.ts), over a fake room. */
import { describe, expect, test, vi } from 'vitest';
import { DuelSession, duelCodeOf, newDuelCode, type DuelSocket } from '../../src/net/duel';

/** Two sessions joined as the room server joins them. */
function room() {
  const sockets: (DuelSocket & { sent: string[] })[] = [];
  const logs: string[][] = [[], []];
  const join = (i: number): DuelSession =>
    new DuelSession('abcd1234', {
      onPeer: (here) => logs[i]!.push(here ? 'here' : 'gone'),
      onBothReady: () => logs[i]!.push('fight'),
      onRematchAsked: () => logs[i]!.push('rematch?'),
      onState: (m) => logs[i]!.push(`state ${(m as { x: number }).x}`),
      onEnd: (why) => logs[i]!.push(why),
    }, () => {
      const s = { readyState: 1, sent: [], onmessage: null, onclose: null, close: () => undefined, send: (t: string) => { s.sent.push(t); if (t !== 'ping') hear(1 - i, t); } } as unknown as DuelSocket & { sent: string[] };
      sockets[i] = s;
      return s;
    });
  const hear = (i: number, text: string): void => void sockets[i]?.onmessage?.call(sockets[i] as unknown as WebSocket, { data: text } as MessageEvent);
  const shut = (i: number, code: number): void => void sockets[i]?.onclose?.call(sockets[i] as unknown as WebSocket, { code } as CloseEvent);
  const a = join(0), b = join(1);
  hear(0, '{"k":"hi","side":0,"peer":false}');
  hear(1, '{"k":"hi","side":1,"peer":true}');
  hear(0, '{"k":"peer","here":true}');
  return { a, b, logs, hear, shut };
}

describe('duel link', () => {
  test('a new code is accepted from a link; anything else is not', () => {
    const code = newDuelCode();
    expect(duelCodeOf(`#duel=${code}`)).toBe(code);
    for (const h of ['', '#duel=', '#duel=short', '#duel=../../evil1', '#dogfight']) expect(duelCodeOf(h)).toBeUndefined();
  });
});

describe('DuelSession', () => {
  test('the fight starts on both sides when both are ready, whoever is first', () => {
    const { a, b, logs } = room();
    expect([a.side, b.side]).toEqual([0, 1]);
    a.nextRound();
    b.nextRound();
    b.sayReady();
    expect(logs[0]).not.toContain('fight');
    a.sayReady();
    expect(logs[0]).toEqual(['gone', 'here', 'fight']);
    expect(logs[1]).toEqual(['here', 'fight']);
  });

  test('a rematch waits for the friend, and states of the last fight are dropped', () => {
    const { a, b, logs } = room();
    for (const s of [a, b]) s.nextRound();
    for (const s of [a, b]) s.sayReady();
    a.sendState({ k: 's', x: 1 });
    a.askRematch();
    a.nextRound();
    a.sayReady();
    a.sendState({ k: 's', x: 2 });
    expect(logs[1]).toEqual(['here', 'fight', 'state 1', 'rematch?']);
    b.nextRound();
    b.sayReady();
    expect(logs[0]!.filter((x) => x === 'fight')).toHaveLength(2);
    expect(logs[1]!.filter((x) => x === 'fight')).toHaveLength(2);
  });

  test('a friend who reloads the page starts again from the first fight', () => {
    const { a, logs, hear } = room();
    a.nextRound();
    a.sayReady();
    hear(0, '{"k":"peer","here":false}');
    hear(0, '{"k":"peer","here":true}');
    a.nextRound();
    a.sayReady();
    expect(logs[0]).not.toContain('fight');
    hear(0, '{"k":"ready","n":1}');
    expect(logs[0]).toContain('fight');
  });

  test('says why it ended, once, and not after leaving; nonsense is ignored', () => {
    const { a, logs, hear, shut } = room();
    for (const t of ['', '{', 'null', '[]', '5', '{"k":"ready"}']) hear(0, t);
    shut(1, 4001);
    shut(1, 1006);
    expect(logs[1]!.slice(1)).toEqual(['full']);
    a.close();
    shut(0, 1006);
    expect(logs[0]).toEqual(['gone', 'here']);
  });

  test('keeps a waiting connection alive', () => {
    vi.useFakeTimers();
    const ping = vi.fn();
    const s = new DuelSession('abcd1234', { onPeer() {}, onBothReady() {}, onRematchAsked() {}, onState() {}, onEnd() {} }, () => ({ readyState: 1, send: ping, close() {}, onmessage: null, onclose: null }));
    vi.advanceTimersByTime(60000);
    expect(ping).toHaveBeenCalledWith('ping');
    s.close();
    vi.useRealTimers();
  });
});
