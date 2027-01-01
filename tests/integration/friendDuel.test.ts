/**
 * tests/integration/friendDuel.test.ts — a friend duel as two browsers play it: two worlds, each
 * flying its own jet, joined by nothing but the messages (sent as JSON, arriving late and unevenly).
 */
import { describe, expect, test } from 'vitest';
import type { EntityId, PilotInputs, SimEvent } from '../../src/contracts/core';
import type { World } from '../../src/contracts/sim';
import { buildWorldDependencies, createWorld } from '../../src/core';
import { friendDuelMission } from '../../src/core/missions/catalogue';

const inputs = (over: Partial<PilotInputs> = {}): PilotInputs => ({
  pitch: 0, roll: 0, yaw: 0, throttle: 0.8, afterburner: false, brakes: 0, gearDown: false,
  airbrake: false, trigger: false, launch: false, cycleWeapon: false, cycleTarget: false, ...over,
});

interface Seat {
  world: World;
  me: EntityId;
  other: EntityId;
  events: SimEvent[];
  inbox: { at: number; text: string }[];
  say: boolean;
}

function seat(side: 0 | 1): Seat {
  const m = friendDuelMission(side);
  const world = createWorld(buildWorldDependencies(m));
  world.loadMission(m);
  const other = [...(world as unknown as { hostileAircraftIds: Set<EntityId> }).hostileAircraftIds][0]!;
  return { world, me: world.getPlayerEntityId(), other, events: [], inbox: [], say: true };
}

type Fly = (s: Seat, t: number) => Partial<PilotInputs>;
const straight: Fly = (_s, t) => ({ cycleWeapon: t < 4, cycleTarget: t < 4 });

/** Runs both worlds for `sec`; messages take 60 to 110 ms. Calls `each` every tick. */
function fight(a: Seat, b: Seat, sec: number, flyA: Fly, flyB: Fly, each?: (t: number) => void): void {
  const drained: SimEvent[] = new Array(256);
  const from = a.world.tick;
  for (let t = from; t < from + sec * 120; t++) {
    for (const [s, o, fly] of [[a, b, flyA], [b, a, flyB]] as const) {
      while (s.inbox[0] && s.inbox[0].at <= t) s.world.receiveDuel(JSON.parse(s.inbox.shift()!.text));
      s.world.setPlayerInput(s.me, inputs(fly(s, t)));
      s.world.stepOnce();
      const n = s.world.drainEvents(drained);
      for (let i = 0; i < n; i++) s.events.push(drained[i]!);
      if (t % 6 === 0 && s.say) {
        const last = o.inbox[o.inbox.length - 1]?.at ?? 0;
        o.inbox.push({ at: Math.max(last, t + 7 + ((t / 6) * 7) % 6), text: JSON.stringify(s.world.composeDuel()) });
      }
    }
    each?.(t);
  }
}

const has = (s: Seat, type: SimEvent['type'], who?: EntityId): boolean =>
  s.events.some((e) => e.type === type && (who === undefined || ('targetId' in e ? e.targetId : 'entityId' in e ? e.entityId : undefined) === who));
const launchWhenLocked: Fly = (s, t) => ({ ...straight(s, t), launch: s.world.getCombatStatus(s.me)!.lockState === 'locked' && t % 360 < 10 });

describe('friend duel', () => {
  test('each player sees the other jet where it is, about 0.2 s late, moving smoothly', () => {
    const a = seat(0), b = seat(1);
    let worst = 0, jump = 0, was: number | undefined;
    fight(a, b, 12, (_s, t) => ({ roll: t > 240 ? 0.3 : 0, pitch: t > 240 ? 0.3 : 0 }), straight, (t) => {
      if (t < 120) return;
      const real = a.world.getEntityState(a.me)!, seen = b.world.getEntityState(b.other)!;
      worst = Math.max(worst, Math.hypot(real.pos.x - seen.pos.x, real.pos.y - seen.pos.y, real.pos.z - seen.pos.z));
      if (was !== undefined) jump = Math.max(jump, Math.hypot(seen.pos.x - was, 0));
      was = seen.pos.x;
    });
    expect(worst).toBeGreaterThan(20);
    expect(worst).toBeLessThan(80);
    // One tick at 300 m/s is 2.5 m.
    expect(jump).toBeLessThan(5);
  });

  test('a missile is seen and warned of by its target, and the kill ends the fight on both sides', () => {
    const a = seat(0), b = seat(1);
    let warned = false;
    fight(a, b, 40, launchWhenLocked, straight, () => {
      warned ||= b.world.getCombatStatus(b.me)!.missileInboundWarning;
    });
    expect(b.events.some((e) => e.type === 'missileLaunch' && e.shooterId === b.other)).toBe(true);
    expect(warned).toBe(true);
    expect(has(b, 'kill', b.me)).toBe(true);
    expect(has(a, 'kill', a.other)).toBe(true);
    expect(a.events.find((e) => e.type === 'missionEnded')).toMatchObject({ outcome: 'success' });
    expect(b.events.find((e) => e.type === 'missionEnded')).toMatchObject({ outcome: 'failure' });
    expect(a.world.getEntityState(a.me)!.alive).toBe(true);
  });

  test('gun hits: the shooter\'s browser decides them, the target takes the damage once', () => {
    const a = seat(0), b = seat(1);
    fight(a, b, 1, straight, straight);
    // The damage the shooter has done to the jet as it sees it, arriving twice.
    a.world.getDamageState(a.other)!.structurePct = 0.6;
    fight(a, b, 1, straight, straight);
    expect(b.world.getDamageState(b.me)!.structurePct).toBeCloseTo(0.6);
    expect(a.world.getDamageState(a.me)!.structurePct).toBe(1);
  });

  test('the other jet\'s gun fires here, for show only', () => {
    const a = seat(0), b = seat(1);
    fight(a, b, 2, (s, t) => ({ ...straight(s, t), trigger: t > 60 }), straight);
    expect(b.events.some((e) => e.type === 'gunFire' && e.shooterId === b.other)).toBe(true);
    expect(has(b, 'hit')).toBe(false);
  });

  test('flares reach the shooter\'s browser', () => {
    const a = seat(0), b = seat(1);
    fight(a, b, 3, straight, (s, t) => ({ ...straight(s, t), dispenseFlare: t === 60 || t === 200 }));
    const flares = (s: Seat, who: EntityId): number => s.events.filter((e) => e.type === 'countermeasure' && e.kind === 'flare' && e.entityId === who).length;
    expect(flares(b, b.me)).toBeGreaterThan(0);
    expect(flares(a, a.other)).toBe(flares(b, b.me));
  });

  test('a pilot who flies into the ground loses', () => {
    const a = seat(0), b = seat(1);
    fight(a, b, 2, straight, straight);
    b.world.getDamageState(b.me)!.structurePct = 0;
    fight(a, b, 1, straight, straight);
    expect(b.events.find((e) => e.type === 'missionEnded')).toMatchObject({ outcome: 'failure' });
    expect(a.events.find((e) => e.type === 'missionEnded')).toMatchObject({ outcome: 'success' });
    expect(has(a, 'kill')).toBe(false);
  });

  test('nonsense from the other side is ignored', () => {
    const a = seat(0);
    for (const m of [null, 5, {}, { k: 's' }, { ...(a.world.composeDuel() as object), p: [NaN, 0, 0] }, { ...(a.world.composeDuel() as object), d: 'x' }]) a.world.receiveDuel(m);
    for (let t = 0; t < 120; t++) a.world.stepOnce();
    expect(a.world.getEntityState(a.other)!.alive).toBe(true);
  });
});
