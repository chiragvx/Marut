/**
 * src/script/missions/dogfight.ts — "Dogfight now": no radio, no steps. The tracker says where the
 * bandit is in plain words (a first-time pilot loses sight of it after the first pass), and a
 * marker shows it until it is designated.
 */
import type { EntityId, SimEvent } from '../../contracts/core';
import { ScriptBase, type ScriptFrame } from '../director';
import { wrapDeg } from '../geo';

/** "ahead", "to your left", "behind you, right"... for a bearing off the nose, deg (+ right). */
export function whereWords(offDeg: number): string {
  const a = Math.abs(offDeg);
  const side = offDeg < 0 ? 'left' : 'right';
  if (a < 20) return 'ahead';
  if (a < 60) return `ahead, ${side}`;
  if (a < 120) return `to your ${side}`;
  return `behind you, ${side}`;
}

export class DogfightScript extends ScriptBase {
  constructor(private readonly task = 'Shoot down the JF-17', private readonly foe = 'Bandit') {
    super('NETRA', 'TIGER 1');
  }

  update(f: ScriptFrame): void {
    this.t = f.t;
    const b = f.hostiles[0];
    // (Once it is designated the target box shows it.)
    this.marks = b && f.targetId !== b.id ? [{ name: this.foe, x: b.x, y: b.y, z: b.z, objective: true }] : [];
    if (!b) {
      if (this.done('seen')) this.setObjective(1, 1, 'Splash one!', '');
      return;
    }
    this.once('seen');
    const p = f.player;
    const km = Math.hypot(b.x - p.x, b.y - p.y, b.z - p.z) / 1000;
    const bearing = (Math.atan2(b.x - p.x, -(b.z - p.z)) * 180) / Math.PI;
    this.setObjective(1, 1, this.task, `${km.toFixed(1)} km, ${whereWords(wrapDeg(bearing - (p.headingRad * 180) / Math.PI))}`);
  }

  event(_e: SimEvent, _playerId: EntityId): void {
    /* the tracker needs no events */
  }
}
