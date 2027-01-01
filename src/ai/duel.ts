/**
 * src/ai/duel.ts — how a duellist (AiPilotSpawnParams.duel) chases its target: a hard turn that
 * keeps its height and speed, at full power, until it is flying at the target. The normal Intercept /
 * Merge goals turn gently at a cruise speed, so after the first pass the target simply flies away.
 */
import type { PilotContext, Vec3Like } from '../contracts/core';
import type { AiDifficultyProfile, FlightGoal } from '../contracts/ai';
import { ControlGains, PitchMode } from '../contracts/ai';
import { clamp, wrapAngleSigned } from '../math';
import { headingOfDelta } from './formation';

/** Off the flight path by this much or more: pull at full g. */
const FULL_PULL_RAD = 0.6;
/** The turn the jet can keep up at low level speeds: this much g at this airspeed, falling with its square. */
const FULL_G = 6;
const FULL_G_IAS_MPS = 200;
/** The climb or dive asked of the turn, g per rad between the flight path and the target. */
const CLIMB_G_GAIN = 4;
/** The steepest climb or dive flown after the target, rad: a slow jet cannot afford more. */
const MAX_PATH_RAD = 0.4;
/** Afterburner below this airspeed (turning bleeds it), m/s. */
const AB_BELOW_IAS_MPS = 230;

/** `aim`: where the target is, or where it should be by now if it is out of sight. */
export function buildDuelGoal(ctx: PilotContext, aim: Readonly<Vec3Like>, difficulty: Readonly<AiDifficultyProfile>, out: FlightGoal): FlightGoal {
  const { pos, vel } = ctx.self;
  const dx = aim.x - pos.x;
  const dz = aim.z - pos.z;
  // From the flight path, not the nose: the nose rides high when slow, and steering by it dives and zooms.
  const off = wrapAngleSigned(headingOfDelta(dx, dz) - headingOfDelta(vel.x, vel.z));
  const climb = clamp(Math.atan2(aim.y - pos.y, Math.hypot(dx, dz)), -MAX_PATH_RAD, MAX_PATH_RAD) - Math.atan2(vel.y, Math.hypot(vel.x, vel.z));

  const inbound = ctx.combat.missileInboundWarning;
  // No harder than the speed allows (pulling full g when slow only bleeds what is left), except to beat a missile.
  const maxG = inbound ? difficulty.maxCommandedGLoad : clamp(FULL_G * (ctx.telemetry.iasMps / FULL_G_IAS_MPS) ** 2, 2, difficulty.maxCommandedGLoad);
  // The lift wanted: up (1 g holds the flight path) and sideways (the turn). Bank to it and pull.
  const up = clamp(1 + CLIMB_G_GAIN * climb, 0.2, 0.9 * maxG);
  const side = clamp(off / FULL_PULL_RAD, -1, 1) * Math.sqrt(maxG * maxG - up * up);
  out.pitchMode = PitchMode.GLoad;
  out.desiredGLoad = Math.hypot(up, side);
  out.desiredBankRad = clamp(Math.atan2(side, up), -ControlGains.MAX_MANOEUVRE_BANK_RAD, ControlGains.MAX_MANOEUVRE_BANK_RAD);
  out.desiredAltitudeM = aim.y;
  out.desiredSpeedMps = 280;
  out.throttleOverride = 1;
  // No afterburner with a missile inbound: it makes the flares much less tempting.
  out.afterburnerOverride = !inbound && ctx.telemetry.iasMps < AB_BELOW_IAS_MPS;
  out.gearDown = false;
  out.airbrake = false;
  return out;
}
