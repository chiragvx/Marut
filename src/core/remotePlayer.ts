/**
 * src/core/remotePlayer.ts — the other human in a friend duel. Each browser flies its own jet and
 * shows the other's from the states it sends (about 20 a second), a moment behind and smoothed.
 *
 * Who decides what:
 *   - a jet's position, and whether it is still flying: its own pilot's browser;
 *   - a gun round's or missile's hit: the shooter's browser, against the jet as the shooter sees it.
 *     It sends the damage, and the target's browser applies it;
 *   - flares: sent, so they decoy the missile in the shooter's browser.
 * A missile in flight is sent like the jet and flies here as a plain entity: it is seen, and heard by
 * the missile warning, but hits nothing here.
 */
import { AIRCRAFT_MODEL_MASK, EntityFlag, EntityKind, NO_ENTITY_ID, WeaponKind } from '../contracts/core';
import type { DamageState, EntityId, EntityState, PilotInputs, SimEvent, Vec3Like } from '../contracts/core';
import { Quat } from '../math';

/** [id, store, x, y, z, vx, vy, vz, qx, qy, qz, qw] */
type NetMissile = number[];
/** What one browser tells the other about its own jet, and the damage it has done. */
export interface DuelState {
  k: 's';
  /** The sender's sim time, s. */
  t: number;
  p: number[];
  v: number[];
  q: number[];
  /** Elevon left, right, rudder, gear, throttle, afterburner level. */
  c: number[];
  /** EntityFlags, hp, alive (0/1), stores, storesB, trigger (0/1). */
  f: number[];
  /** Times the flare / chaff key has been pressed. */
  cm: [number, number];
  m: NetMissile[];
  /** The receiver's jet's damage by this sender's hits (see packDamage). */
  d: number[];
  /** Hits and kills since the last message, for the receiver's effects: [what, x, y, z, damage]. */
  e: (string | number)[][];
}

/** How far behind the newest state the other jet is drawn, s: two messages, so one may come late. */
const DELAY_SEC = 0.1;
/** Past the newest state the jet flies straight on for at most this long, s. */
const MAX_EXTRAPOLATE_SEC = 1;
const MAX_STATES = 40;

/** Bits that are ours, not the sender's. */
const KEEP_FLAGS = EntityFlag.IsPlayer | AIRCRAFT_MODEL_MASK;

function packDamage(d: Readonly<DamageState>): number[] {
  const c = d.controlSurfaces;
  return [d.structurePct, d.engineHealthPct, c.elevonL, c.elevonR, c.rudder, d.radarHealthPct, d.gearHealthPct, d.hydraulicsOk ? 1 : 0, d.fuelLeak ? 0 : 1];
}

/** Damage only ever adds up: each system keeps the worse of what it has and what is sent. */
function applyDamage(d: DamageState, n: readonly number[]): void {
  const c = d.controlSurfaces;
  d.structurePct = Math.min(d.structurePct, n[0]!);
  d.engineHealthPct = Math.min(d.engineHealthPct, n[1]!);
  c.elevonL = Math.min(c.elevonL, n[2]!);
  c.elevonR = Math.min(c.elevonR, n[3]!);
  c.rudder = Math.min(c.rudder, n[4]!);
  d.radarHealthPct = Math.min(d.radarHealthPct, n[5]!);
  d.gearHealthPct = Math.min(d.gearHealthPct, n[6]!);
  d.hydraulicsOk &&= n[7]! > 0;
  d.fuelLeak ||= n[8]! === 0;
}

const numbers = (v: unknown, n: number): v is number[] => Array.isArray(v) && v.length === n && v.every((x) => typeof x === 'number' && Number.isFinite(x));

/** A message from the other browser, checked before anything uses it. */
export function isDuelState(m: unknown): m is DuelState {
  const s = m as Partial<DuelState> | null;
  return (
    typeof s === 'object' && s !== null && s.k === 's' && typeof s.t === 'number' && Number.isFinite(s.t) &&
    numbers(s.p, 3) && numbers(s.v, 3) && numbers(s.q, 4) && numbers(s.c, 6) && numbers(s.f, 6) && numbers(s.cm, 2) && numbers(s.d, 9) &&
    Array.isArray(s.m) && s.m.length <= 16 && s.m.every((x) => numbers(x, 12)) &&
    Array.isArray(s.e) && s.e.length <= 64 && s.e.every((x) => Array.isArray(x) && typeof x[0] === 'string' && numbers(x.slice(1), 4))
  );
}

/** What the world lends it. */
export interface RemoteHost {
  entity(id: EntityId): EntityState | undefined;
  damage(id: EntityId): DamageState | undefined;
  /** The player's own missiles in flight. */
  ownMissiles(each: (m: EntityState) => void): void;
  spawnMissile(pos: Vec3Like): EntityId;
  despawn(id: EntityId): void;
  push(e: SimEvent): void;
  /** Whoever crippled this aircraft lately. */
  creditCrash(id: EntityId): EntityId | undefined;
}

const round = (x: number, k: number): number => Math.round(x * k) / k;
const vec = (v: Readonly<Vec3Like>, k: number): number[] => [round(v.x, k), round(v.y, k), round(v.z, k)];
const quat = (q: { x: number; y: number; z: number; w: number }): number[] => [round(q.x, 1e5), round(q.y, 1e5), round(q.z, 1e5), round(q.w, 1e5)];

export class RemotePlayer {
  private readonly states: DuelState[] = [];
  /** Local sim time minus the sender's, s. */
  private offset: number | undefined;
  /** Their missiles in flight here: the sender's id to ours. */
  private readonly missiles = new Map<number, EntityId>();
  private cmSeen: [number, number] = [0, 0];
  private cmDue: [number, number] = [0, 0];
  private readonly cmSent: [number, number] = [0, 0];
  private readonly prevKeys = [false, false];
  private outEvents: (string | number)[][] = [];
  private readonly a = { x: 0, y: 0, z: 0, w: 1 };
  private readonly b = { x: 0, y: 0, z: 0, w: 1 };

  constructor(readonly id: EntityId, private readonly playerId: EntityId, private readonly host: RemoteHost) {}

  get stores(): readonly [number, number] | undefined {
    const s = this.states[this.states.length - 1];
    return s ? [s.f[3]!, s.f[4]!] : undefined;
  }

  // ---- what we hear ----

  receive(s: DuelState, nowSec: number): void {
    const last = this.states[this.states.length - 1];
    if (last && s.t <= last.t) return;
    // The clocks' difference, from the quickest messages; it creeps up if the other side falls behind.
    const off = nowSec - s.t;
    this.offset = this.offset === undefined || off < this.offset ? off : this.offset + (off - this.offset) * 0.02;
    this.states.push(s);
    if (this.states.length > MAX_STATES) this.states.shift();

    for (const i of [0, 1] as const) {
      this.cmDue[i] += Math.max(0, Math.min(8, s.cm[i] - this.cmSeen[i]));
      this.cmSeen[i] = s.cm[i];
    }
    const mine = this.host.damage(this.playerId);
    if (mine) applyDamage(mine, s.d);
    for (const [what, x, y, z, damage] of s.e) {
      const pos = { x: x as number, y: y as number, z: z as number };
      if (what === 'gun' || what === 'missile') this.host.push({ type: 'hit', targetId: this.playerId, sourceId: this.id, damage: damage as number, weapon: what === 'gun' ? WeaponKind.Gun : WeaponKind.IrMissile, pos });
      else if (what === 'kill') this.host.push({ type: 'kill', targetId: this.playerId, sourceId: this.id });
      else if (what === 'boom') this.host.push({ type: 'explosion', pos, radiusM: damage as number, causedBy: this.id });
    }
  }

  /** Once a tick, before the combat step: puts the other jet and its missiles where they are now. */
  step(nowSec: number, inputs: PilotInputs): void {
    const jet = this.host.entity(this.id);
    inputs.trigger = false;
    inputs.launch = false;
    inputs.dispenseFlare = this.pulse(0, inputs.dispenseFlare);
    inputs.dispenseChaff = this.pulse(1, inputs.dispenseChaff);
    if (!jet || !jet.alive || this.offset === undefined) return;
    const t = nowSec - this.offset - DELAY_SEC;
    const n = this.states.length;
    let i = n - 1;
    while (i > 0 && this.states[i]!.t > t) i--;
    const from = this.states[i]!;
    const to = this.states[i + 1];
    if (to) this.between(from.p, from.v, from.q, to.p, to.v, to.q, from.t, to.t, t, jet);
    else this.ahead(from.p, from.v, from.q, Math.min(Math.max(0, t - from.t), MAX_EXTRAPOLATE_SEC), jet);

    const [elevonL, elevonR, rudder, gearPos, throttle, ab] = from.c as [number, number, number, number, number, number];
    jet.elevonL = elevonL;
    jet.elevonR = elevonR;
    jet.rudder = rudder;
    jet.gearPos = gearPos;
    jet.throttle = throttle;
    jet.afterburnerOn = ab > 0;
    jet.afterburnerLevel = ab;
    jet.flags = (jet.flags & KEEP_FLAGS) | (from.f[0]! & ~KEEP_FLAGS);
    inputs.trigger = from.f[5]! > 0;

    this.stepMissiles(from, to, t);

    jet.hp = from.f[1]!;
    if (from.f[2] === 0) {
      jet.alive = false;
      jet.hp = 0;
      this.host.push({ type: 'crash', entityId: this.id, pos: { ...jet.pos } });
      const by = this.host.creditCrash(this.id);
      if (by !== undefined) this.host.push({ type: 'kill', targetId: this.id, sourceId: by });
    }
  }

  private pulse(i: 0 | 1, was: boolean | undefined): boolean {
    if (was || this.cmDue[i] <= 0) return false;
    this.cmDue[i]--;
    return true;
  }

  private stepMissiles(from: DuelState, to: DuelState | undefined, t: number): void {
    for (const [theirs, ours] of this.missiles) {
      if (from.m.some((m) => m[0] === theirs)) continue;
      this.host.despawn(ours);
      this.missiles.delete(theirs);
    }
    for (const m of from.m) {
      let id = this.missiles.get(m[0]!);
      if (id === undefined) {
        id = this.host.spawnMissile({ x: m[2]!, y: m[3]!, z: m[4]! });
        if (id === NO_ENTITY_ID) continue;
        this.missiles.set(m[0]!, id);
        const e = this.host.entity(id);
        if (e) e.stores = m[1]!;
        this.host.push({ type: 'missileLaunch', shooterId: this.id, missileId: id, weapon: WeaponKind.IrMissile });
      }
      const e = this.host.entity(id);
      if (!e) continue;
      const next = to?.m.find((x) => x[0] === m[0]);
      if (to && next) this.between(m.slice(2, 5), m.slice(5, 8), m.slice(8), next.slice(2, 5), next.slice(5, 8), next.slice(8), from.t, to.t, t, e);
      else this.ahead(m.slice(2, 5), m.slice(5, 8), m.slice(8), Math.min(Math.max(0, t - from.t), MAX_EXTRAPOLATE_SEC), e);
    }
  }

  /** Between two states: a curve through both positions with both velocities. */
  private between(p0: number[], v0: number[], q0: number[], p1: number[], v1: number[], q1: number[], t0: number, t1: number, t: number, e: EntityState): void {
    const h = t1 - t0;
    const u = Math.min(1, Math.max(0, (t - t0) / h));
    const u2 = u * u, u3 = u2 * u;
    const axes = ['x', 'y', 'z'] as const;
    for (let i = 0; i < 3; i++) {
      const k = axes[i]!;
      e.pos[k] = (2 * u3 - 3 * u2 + 1) * p0[i]! + (u3 - 2 * u2 + u) * h * v0[i]! + (3 * u2 - 2 * u3) * p1[i]! + (u3 - u2) * h * v1[i]!;
      e.vel[k] = v0[i]! + (v1[i]! - v0[i]!) * u;
    }
    this.load(this.a, q0);
    this.load(this.b, q1);
    Quat.slerp(this.a, this.b, u, e.rot);
  }

  private ahead(p: number[], v: number[], q: number[], dt: number, e: EntityState): void {
    e.pos.x = p[0]! + v[0]! * dt;
    e.pos.y = p[1]! + v[1]! * dt;
    e.pos.z = p[2]! + v[2]! * dt;
    e.vel.x = v[0]!;
    e.vel.y = v[1]!;
    e.vel.z = v[2]!;
    this.load(e.rot, q);
  }

  private load(out: { x: number; y: number; z: number; w: number }, q: number[]): void {
    out.x = q[0]!;
    out.y = q[1]!;
    out.z = q[2]!;
    out.w = q[3]!;
  }

  // ---- what we say ----

  /** The player's countermeasure keys, once a tick: each press is sent. */
  watchKeys(inputs: Readonly<PilotInputs>): void {
    const keys = [inputs.dispenseFlare ?? false, inputs.dispenseChaff ?? false];
    for (const i of [0, 1] as const) {
      if (keys[i] && !this.prevKeys[i]) this.cmSent[i]++;
      this.prevKeys[i] = keys[i]!;
    }
  }

  /** Our hits on the other jet, for its pilot's effects. */
  observe(events: readonly SimEvent[], n: number): void {
    for (let i = 0; i < n; i++) {
      const e = events[i]!;
      if (e.type === 'hit' && e.sourceId === this.playerId && e.targetId === this.id) this.outEvents.push([e.weapon === 'gun' ? 'gun' : 'missile', ...vec(e.pos, 10), round(e.damage, 1e3)]);
      else if (e.type === 'kill' && e.sourceId === this.playerId && e.targetId === this.id) this.outEvents.push(['kill', 0, 0, 0, 0]);
      else if (e.type === 'explosion' && e.causedBy === this.playerId) this.outEvents.push(['boom', ...vec(e.pos, 10), e.radiusM]);
    }
  }

  compose(nowSec: number, inputs: Readonly<PilotInputs>): DuelState | undefined {
    const me = this.host.entity(this.playerId);
    const theirs = this.host.damage(this.id);
    if (!me || !theirs) return undefined;
    const m: NetMissile[] = [];
    this.host.ownMissiles((e) => {
      if (m.length < 16) m.push([e.id, e.stores ?? 0, ...vec(e.pos, 100), ...vec(e.vel, 100), ...quat(e.rot)]);
    });
    const ab = me.afterburnerOn ? Math.max(0.02, me.afterburnerLevel ?? 1) : 0;
    const e = this.outEvents.splice(0, 64);
    return {
      k: 's',
      t: round(nowSec, 1e4),
      p: vec(me.pos, 100),
      v: vec(me.vel, 100),
      q: quat(me.rot),
      c: [me.elevonL, me.elevonR, me.rudder, me.gearPos, me.throttle, ab].map((x) => round(x, 1e3)),
      f: [me.flags, Math.round(me.hp), me.alive ? 1 : 0, me.stores ?? 0, me.storesB ?? 0, inputs.trigger && me.alive ? 1 : 0],
      cm: [this.cmSent[0], this.cmSent[1]],
      m,
      d: packDamage(theirs),
      e,
    };
  }
}
