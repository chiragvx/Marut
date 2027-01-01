/**
 * tests/integration/dogfightNow.test.ts — "Dogfight now" puts a first-time pilot in a fair fight: in
 * the air, gear up, the bandit ahead and inside missile range, and time to find the keys.
 */
import { describe, expect, test } from 'vitest';
import type { AiDifficulty, PilotInputs, SimEvent } from '../../src/contracts/core';
import { EntityKindCode, SNAPSHOT_FLOATS, SnapshotEntity, SnapshotHeader, entityFieldOffset } from '../../src/contracts/core';
import { buildWorldDependencies, createWorld, resolveBuiltinMission } from '../../src/core';

const inputs = (over: Partial<PilotInputs> = {}): PilotInputs => ({
  pitch: 0, roll: 0, yaw: 0, throttle: 0.8, afterburner: false, brakes: 0, gearDown: false,
  airbrake: false, trigger: false, launch: false, cycleWeapon: false, cycleTarget: false, ...over,
});

function start(difficulty: AiDifficulty = 'rookie', seed?: number) {
  const base = resolveBuiltinMission('dogfight-now');
  const mission = { ...base, world: seed === undefined ? base.world : { ...base.world, seed }, aiFlights: base.aiFlights.map((f) => ({ ...f, difficulty })) };
  const world = createWorld(buildWorldDependencies(mission));
  world.loadMission(mission);
  const id = world.getPlayerEntityId();
  const snap = new Float64Array(SNAPSHOT_FLOATS);
  world.writeSnapshot(snap);
  let banditId = -1;
  for (let i = 0; i < snap[SnapshotHeader.ENTITY_COUNT_OFFSET]!; i++) {
    const eid = snap[entityFieldOffset(i, SnapshotEntity.ID)]!;
    if (snap[entityFieldOffset(i, SnapshotEntity.KIND)] === EntityKindCode.aircraft && eid !== id) banditId = eid;
  }
  return { world, id, banditId };
}

describe('Dogfight now', () => {
  test('starts in the air with the bandit ahead and close', () => {
    const { world, id, banditId } = start();
    const p = world.getEntityState(id)!;
    const b = world.getEntityState(banditId)!;
    expect(p.pos.y).toBeGreaterThan(3000);
    expect(p.gearPos).toBe(0);
    const dx = b.pos.x - p.pos.x;
    const dz = b.pos.z - p.pos.z;
    expect(Math.hypot(dx, dz)).toBeLessThan(6000);
    // Heading 0 is -z: within 25 degrees of the nose.
    expect(Math.abs(Math.atan2(dx, -dz))).toBeLessThan((25 * Math.PI) / 180);
  });

  // As main.ts's resumeFlight does: a missile selected and the bandit designated at Start.
  const armed = (t: number): Partial<PilotInputs> => ({ cycleWeapon: t < 4, cycleTarget: t < 4 });

  test('the Start presses give a missile lock, and firing on it downs the rookie', () => {
    const { world, id, banditId } = start();
    const drained: SimEvent[] = new Array(256);
    let lockedAt = -1;
    let killedAt = -1;
    for (let t = 0; t < 120 * 40 && killedAt < 0; t++) {
      const locked = world.getCombatStatus(id)!.lockState === 'locked';
      if (locked && lockedAt < 0) lockedAt = t / 120;
      world.setPlayerInput(id, inputs({ ...armed(t), launch: locked && t > 120 * 8 && t % 360 < 10 }));
      world.stepOnce();
      const n = world.drainEvents(drained);
      for (let i = 0; i < n; i++) {
        const e = drained[i]!;
        if (e.type === 'kill' && e.targetId === banditId) killedAt = t / 120;
      }
    }
    expect(lockedAt).toBeGreaterThanOrEqual(0);
    expect(lockedAt).toBeLessThan(3);
    expect(killedAt).toBeGreaterThan(0);
  });

  test('a pilot still looking for the keys is not shot down in the first 30 s', () => {
    const { world, id } = start();
    for (let t = 0; t < 120 * 30; t++) {
      world.setPlayerInput(id, inputs());
      world.stepOnce();
    }
    expect(world.getEntityState(id)?.alive).toBe(true);
  });

  test('the bandit turns in to fight; it does not fly home at the start', () => {
    const { world, id, banditId } = start('veteran');
    const range = (): number => {
      const p = world.getEntityState(id)!.pos;
      const b = world.getEntityState(banditId)!.pos;
      return Math.hypot(b.x - p.x, b.y - p.y, b.z - p.z);
    };
    const drained: SimEvent[] = new Array(256);
    let near = Infinity;
    let banditFired = false;
    for (let t = 0; t < 120 * 30; t++) {
      world.setPlayerInput(id, inputs());
      world.stepOnce();
      near = Math.min(near, range());
      const n = world.drainEvents(drained);
      for (let i = 0; i < n; i++) {
        const e = drained[i]!;
        if (e.type === 'missileLaunch' && e.shooterId === banditId) banditFired = true;
      }
    }
    expect(near).toBeLessThan(1500);
    expect(banditFired).toBe(true);
  });

  test('an ace shoots down a pilot who only flies straight, more often than not', () => {
    const seeds = [1000, 1077, 1154, 1231, 1308, 1385];
    let lost = 0;
    for (const seed of seeds) {
      const { world, id } = start('ace', seed);
      for (let t = 0; t < 120 * 60; t++) {
        world.setPlayerInput(id, inputs());
        world.stepOnce();
        if (world.getEntityState(id)?.alive !== true) {
          lost++;
          break;
        }
      }
    }
    expect(lost).toBeGreaterThan(seeds.length / 2);
  });
});
