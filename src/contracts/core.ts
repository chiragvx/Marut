/**
 * =============================================================================
 * TEJAS SIM — CORE CONTRACT (docs/spec/contracts/core.ts)
 * =============================================================================
 * Owner: module 00 (docs/spec/00-architecture.md). This file is the ROOT of the
 * contract graph: it imports NOTHING (no other contract, no npm package, no
 * DOM lib). Every other contract file (math.ts, flight.ts, aircraft.ts,
 * terrain.ts, airport.ts, ai.ts, combat.ts, render.ts, input.ts, sim.ts,
 * ui.ts, verify.ts) may `import type { ... } from './core'`.
 *
 * This file contains ONLY interfaces, type aliases, `as const` objects and
 * derived union types, and bare function-signature type aliases
 * (`export type Foo = (...) => Bar`). NO classes with bodies, NO executable
 * logic. It must compile standalone with `tsc --noEmit --strict`.
 *
 * -----------------------------------------------------------------------------
 * COORDINATE FRAMES, UNITS AND SIGN CONVENTIONS — READ THIS BLOCK FIRST.
 * Full derivation and a worked numeric example live in
 * docs/spec/00-architecture.md section 3. This comment is the terse
 * reference; the two documents MUST NOT disagree, and 00-architecture.md is
 * the tie-breaker if they ever appear to.
 *
 * World frame: right-handed, +Y up, +X east, -Z north (+Z south).
 *   heading 0 rad = north (-Z), heading +pi/2 rad = east (+X), heading
 *   increases CLOCKWISE viewed from above (+Y looking down).
 *   forwardWorld(heading) = (sin(heading), 0, -cos(heading)).
 *
 * Body frame: +X forward (nose), +Y up (canopy), +Z right (starboard wing).
 *   Right-handed (X × Y = Z). Body→world rotation is the entity quaternion
 *   `rot` / `q`: v_world = q * v_body * conj(q).
 *
 * Angular velocity `omega = (wx, wy, wz)` is ALWAYS in body frame, rad/s,
 * about body X, Y, Z respectively. Aerodynamic body rates (textbook p, q, r)
 * are NOT the same components 1:1 because the body frame here is Y-up
 * (canopy), not the classical Z-down aero body frame:
 *   p (roll rate,  + = right roll)  =  wx
 *   q (pitch rate, + = nose up)     =  wz
 *   r (yaw rate,   + = nose right)  = -wy
 * Implement and use ONLY through src/math's named accessors so every module
 * agrees: `bodyRateP(omega)`, `bodyRateQ(omega)`, `bodyRateR(omega)`
 * (contracts/math.ts, module 01). Never read `.y` and call it yaw rate.
 *
 * Angle of attack / sideslip, computed from the BODY-FRAME AIRSPEED vector
 * v_air_body = worldToBody(q, v_world_entity - windWorld):
 *   alpha = atan2(-v_air_body.y, v_air_body.x)   (+ = air from below)
 *   beta  = asin(v_air_body.z / |v_air_body|)     (+ = air from the right)
 *
 * Euler yaw/pitch/roll → quaternion (for display and for constructing spawn
 * orientations), composed in this exact order and using these exact axes:
 *   qYaw   = axisAngle(worldY,  PI/2 - headingRad)
 *   qPitch = axisAngle(bodyZ,   pitchRad)      // + = nose up
 *   qRoll  = axisAngle(bodyX,   rollRad)       // + = right wing down
 *   q = qYaw ⊗ qPitch ⊗ qRoll   (Hamilton product, qYaw applied outermost)
 * Sanity check (verified in 00-architecture.md worked example): heading =
 * PI/2 (due east), pitch = 0, roll = 0  ⇒  q = (0,0,0,1) identity.
 *
 * PilotInputs axes: pitch +1 = stick full aft = nose-up command; roll +1 =
 * roll right; yaw +1 = nose right; throttle 0=idle..1=full military.
 *
 * Units: SI throughout runtime code (metres, kilograms, seconds, Newtons,
 * radians). Degrees appear ONLY in data tables / UI and are always suffixed
 * `Deg` in a field name when they do. Gravity = GRAVITY_MPS2 along -Y.
 *
 * Determinism: no `Math.random()` anywhere under src/math, src/physics,
 * src/aircraft, src/terrain, src/airport, src/ai, src/combat, src/core. Use
 * the seeded mulberry32 PRNG from src/math (contracts/math.ts).
 * =============================================================================
 */

// -----------------------------------------------------------------------------
// 0. Generic result type (shared error-handling shape; see 00-architecture.md
//    section "Coding rules — error handling"). Validation / parsing functions
//    return this instead of throwing.
// -----------------------------------------------------------------------------

/** A successful result carrying `value`, or a failure carrying `error`. */
import type { GroundImpactEvent, GroundKillEvent, MissionGroundGroup, RunwayClosedEvent, RunwayCraterEvent, TargetStateEvent } from './ground';

export type Result<T, E = string> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: E };

// -----------------------------------------------------------------------------
// 1. Minimal structural math types. The REAL, full-featured, mutable Vec3/Quat
//    classes are owned by contracts/math.ts (module 01), whose `Vec3`/`Quat`
//    types are structurally assignable to these. Anything in THIS file that
//    only needs to read/write x,y,z(,w) uses these, so core.ts never has to
//    import math.ts (core imports nothing).
// -----------------------------------------------------------------------------

export interface Vec3Like {
  x: number;
  y: number;
  z: number;
}

export interface QuatLike {
  x: number;
  y: number;
  z: number;
  w: number;
}

// -----------------------------------------------------------------------------
// 2. Global numeric constants. Every module reads these from here; nobody
//    redefines them locally.
// -----------------------------------------------------------------------------

/** Fixed sim-worker physics/AI/combat step rate, Hz. Never varies with quality tier. */
export const SIM_HZ = 120;
/** Fixed sim timestep, seconds. = 1 / SIM_HZ. */
export const SIM_DT_SEC = 1 / SIM_HZ;
/** Rate at which the sim worker emits Snapshot buffers to the main thread, Hz. */
export const SNAPSHOT_HZ = 60;
/** Standard gravity, m/s^2, applied along world -Y. */
export const GRAVITY_MPS2 = 9.80665;
/** Distance (m) the render origin must be from the camera before floating-origin rebase. */
export const FLOATING_ORIGIN_REBASE_DISTANCE_M = 4000;
/** ILS localiser full-scale deflection, degrees, used to normalise HUD_OFF_ILS_LOC to [-1,1]. */
export const ILS_LOC_FULL_SCALE_DEG = 2.5;
/** ILS glideslope full-scale deflection, degrees, used to normalise HUD_OFF_ILS_GS to [-1,1]. */
export const ILS_GS_FULL_SCALE_DEG = 0.7;
/** Nominal ILS glideslope angle, radians (~3 degrees), used when a layout does not override it. */
export const ILS_DEFAULT_GLIDESLOPE_RAD = 0.05236;

// -----------------------------------------------------------------------------
// 3. Entity identity.
// -----------------------------------------------------------------------------

export const EntityKind = {
  Aircraft: 'aircraft',
  Missile: 'missile',
  Bullet: 'bullet',
  Effect: 'effect',
  /** Ground units: vehicles, launchers, radars, guns (contracts/ground.ts). */
  Ground: 'ground',
} as const;
export type EntityKind = (typeof EntityKind)[keyof typeof EntityKind];

/** Numeric wire code for EntityKind, used in the Float64 snapshot buffer (see SnapshotEntity below). */
export const EntityKindCode: Record<EntityKind, number> = {
  aircraft: 0,
  missile: 1,
  bullet: 2,
  effect: 3,
  ground: 4,
} as const;
export const EntityKindByCode: readonly EntityKind[] = ['aircraft', 'missile', 'bullet', 'effect', 'ground'];

/** 0 = friendly/player side, 1 = hostile side. Exactly two teams; no neutrals. */
export type Team = 0 | 1;

/**
 * Stable entity identifier = index (low bits) + generation counter (high bits)
 * of the pool slot, so a stale reference (e.g. an AI's remembered target, a
 * missile's seeker lock) can detect that its slot was recycled by a new
 * entity and drop the reference instead of tracking the wrong thing.
 *
 * IMPORTANT: pack/unpack with plain arithmetic, NEVER with `<<`/`>>>`. Bitwise
 * operators in JS coerce to signed 32-bit and `generation << 16` becomes
 * negative once `generation >= 0x8000`, corrupting the id. Always use
 * multiplication/division/modulo as shown in packEntityId/unpackEntityId.
 */
export type EntityId = number;

/** Pool slot index occupies this many low-order "digits" (base ENTITY_INDEX_RADIX) of an EntityId. */
export const ENTITY_INDEX_BITS = 16;
/** = 2^ENTITY_INDEX_BITS. Also the max representable pool size before generation would collide with index. */
export const ENTITY_INDEX_RADIX = 65536;
/** Sentinel EntityId meaning "no entity" (e.g. Contact.id never uses this; used for optional target fields as 0 with a separate boolean, or -1). Consumers should prefer `undefined` over this sentinel where the field is optional. */
export const NO_ENTITY_ID: EntityId = -1;

export type PackEntityId = (index: number, generation: number) => EntityId;
export type UnpackEntityId = (id: EntityId) => { index: number; generation: number };

// -----------------------------------------------------------------------------
// 4. Entity runtime state — the lean, per-tick-mutated state every entity
//    kind carries. This is what src/core pools, what src/physics integrates
//    (aircraft/missiles/bullets), and what gets serialised into a Snapshot.
//    Fields not meaningful for a given EntityKind are present for uniform
//    stride but are zero/ignored (documented per field below).
// -----------------------------------------------------------------------------

export const EntityFlag = {
  /** This entity is the local player's aircraft. */
  IsPlayer: 1 << 0,
  /** Weight-on-wheels: at least one gear leg is compressed against the ground. */
  OnGround: 1 << 1,
  /** Gear is commanded down (may still be transitioning; see gearPos). */
  GearDownCommanded: 1 << 2,
  /** Airbrake/speedbrake commanded extended. */
  AirbrakeOut: 1 << 3,
  /** Exterior lights (cosmetic): navigation lights (red left, green right, white tail). */
  Lights: 1 << 4,
  /** Anti-collision strobes (flashing white). */
  LightsStrobe: 1 << 5,
  /** Landing/taxi light on the nose gear (shines only with the gear down). */
  LightsLanding: 1 << 6,
  /** Formation lights (dim green strips). */
  LightsFormation: 1 << 7,
  /** A free-fall store's retarding tail (ballute) is open. */
  TailOpen: 1 << 8,
  /** A target drone (unmanned, unarmed): drawn as the drone, not as a fighter. Set at spawn. */
  Drone: 1 << 9,
  /** Fuel is being jettisoned (AircraftDefinition.fuelDump): the renderer draws the mist from the outlets. */
  FuelDump: 1 << 10,
  /**
   * An airdrop load's parachute is out of its bag and filling (drawn half-open, streaming along the
   * airflow). With TailOpen: fully open. On a load with OnGround: it has landed (TailOpen there = the
   * canopy lies collapsed beside it).
   */
  CanopyFilling: 1 << 11,
} as const;

/**
 * Which 3D model draws an aircraft (contracts/aircraft.ts AircraftDefinition.renderModel), carried
 * in EntityFlags bits AIRCRAFT_MODEL_SHIFT.. (set at spawn): the renderer picks the model by it.
 * Types without a model of their own are drawn as the Tejas.
 */
export const AircraftModel = { Tejas: 0, Jf17: 1, C17: 2 } as const;
export type AircraftModelCode = (typeof AircraftModel)[keyof typeof AircraftModel];
export const AIRCRAFT_MODEL_SHIFT = 12;
export const AIRCRAFT_MODEL_MASK = 0xf << AIRCRAFT_MODEL_SHIFT;
/** The model code in an aircraft's EntityFlags. */
export const aircraftModelOf = (flags: number): number => (flags & AIRCRAFT_MODEL_MASK) >> AIRCRAFT_MODEL_SHIFT;

/** All exterior-light bits of EntityFlags. */
export const LIGHT_FLAGS_MASK = EntityFlag.Lights | EntityFlag.LightsStrobe | EntityFlag.LightsLanding | EntityFlag.LightsFormation;

/** The light modes the player cycles through (L): name and EntityFlags light bits. */
export const LIGHT_MODES: readonly { name: string; flags: number }[] = [
  { name: 'Off', flags: 0 },
  { name: 'Nav', flags: EntityFlag.Lights },
  { name: 'Nav + strobes', flags: EntityFlag.Lights | EntityFlag.LightsStrobe },
  { name: 'Nav + strobes + landing', flags: EntityFlag.Lights | EntityFlag.LightsStrobe | EntityFlag.LightsLanding },
  { name: 'Formation (covert)', flags: EntityFlag.LightsFormation },
];
export type EntityFlags = number; // bitmask of EntityFlag values

export interface EntityState {
  /** Stable id; see EntityId. */
  id: EntityId;
  kind: EntityKind;
  team: Team;

  /** World-frame position, metres. Absolute (not camera-relative); always a plain float64 JS number, never Math.fround'd. */
  pos: Vec3Like;
  /** Body→world rotation quaternion, unit length. */
  rot: QuatLike;
  /** World-frame linear velocity, m/s. */
  vel: Vec3Like;
  /** Body-frame angular velocity, rad/s, about body X/Y/Z. See the frame comment at the top of this file for the p/q/r mapping. */
  omega: Vec3Like;

  alive: boolean;
  /** Health, 0..100. 0 = destroyed. For bullets this is unused (bullets are removed via `alive=false` on impact/timeout, not hp depletion); always 100 while alive. */
  hp: number;

  // --- Aircraft-specific visual/control state. Zero for missile/bullet/effect. ---
  /** Fuel remaining, kg. Aircraft only; always 0 for missile/bullet/effect. The single authoritative fuel value: src/physics's `stepAircraft` (contracts/flight.ts, module 02) reads and writes this field directly (burns it every substep per that module's fuel-flow-table model) — no other module maintains an independent fuel estimate. src/core initialises it from `AircraftDefinition.maxFuelKg` at spawn. */
  fuelKg: number;
  /** Left elevon deflection, rad. + = trailing edge DOWN (produces a NOSE-DOWN pitching moment about the CG — the conventional elevator/elevon sign: pulling the stick back commands trailing-edge UP, nose-up). Combined asymmetrically (elevonL vs elevonR) it still produces roll exactly as documented on elevonR below; see 00-architecture.md section 3 and 02-flight-model.md section 5.1 for the required sign of `Cm_elevon` (negative) this convention implies. */
  elevonL: number;
  /** Right elevon deflection, rad. Same sign convention as elevonL. */
  elevonR: number;
  /** Rudder deflection, rad. + = trailing edge LEFT (produces nose-left / +wy yawing moment). */
  rudder: number;
  /** Landing gear position, 0 = fully retracted, 1 = fully extended. */
  gearPos: number;
  /** Current throttle lever position actually applied by the flight model, 0..1 (may lag PilotInputs.throttle per engine spool dynamics). */
  throttle: number;
  /** The afterburner is lit (physics/engine.ts: past its ignition delay). */
  afterburnerOn: boolean;
  /**
   * The afterburner's light-off sequence, 0..1 (physics/engine.ts): below AB_LIT_LEVEL the ignition
   * delay, above it the reheat filling from minimum to full. Absent: as `afterburnerOn` (0 or 1).
   */
  afterburnerLevel?: number;
  /**
   * Mass of carried stores (missiles + gun ammunition), kg. Aircraft only. Written each tick by
   * src/core's combat adapter from the live weapon-station counts, so it drops as weapons are
   * used; read by src/physics's `stepAircraft`, whose total mass is
   * `AircraftDefinition.emptyMassKg + fuelKg + storesMassKg`. Optional: absent means 0 (clean).
   */
  storesMassKg?: number;
  /**
   * Airbrake panel extension, 0 (stowed) .. 1 (fully out), moving towards PilotInputs.airbrake at
   * the panels' actuation rate (src/physics/integrator.ts). Drag scales with it. Optional: absent means 0.
   */
  airbrakePos?: number;
  /** Drag area (CD*S, m^2) of carried stores, added to the airframe's drag. Same ownership as storesMassKg. Optional: absent means 0. */
  storesDragAreaM2?: number;
  /**
   * Drop tanks still attached (0 after jettison), and the fuel remaining across all of them, kg.
   * Aircraft only. src/core sets them at spawn from AircraftDefinition.dropTank; src/physics burns
   * tank fuel before internal `fuelKg` and zeroes both on PilotInputs.jettisonTanks. Optional:
   * absent means no tanks.
   */
  dropTankCount?: number;
  dropTankFuelKg?: number;
  /**
   * Attached drop tanks' empty mass (kg) and drag area (m^2), all tanks together, for fits that mix
   * tank types. Absent = dropTankCount x AircraftDefinition.dropTank. Only counted while dropTankCount > 0.
   */
  dropTankShellKg?: number;
  dropTankDragAreaM2?: number;
  /**
   * What the renderer should draw: an aircraft's packed stores (SnapshotEntity.STORES = slots 0-3,
   * STORES_B = slots 4-7), refreshed by src/core each snapshot; a missile's store code (in `stores`),
   * set at launch. Optional: absent means 0.
   */
  stores?: number;
  storesB?: number;

  // --- Transport state (aircraft with AircraftDefinition.highLift/spoilers/engines). Absent on
  // the fighters. Written by src/physics; the renderer reads them to pose the model. ---
  /** Flap lever detent the flaps are travelling to (index into AircraftDefinition.highLift.detents). */
  flapDetent?: number;
  /** Actual flap position in detent units (e.g. 2.5 = halfway from detent 2 to 3); see physics flapAngleDeg for degrees. */
  flapPos?: number;
  /** Flap angle as a fraction of the last detent's (0..1), for drawing. */
  flapFrac?: number;
  /** Slat extension, 0 (in) .. 1 (out). */
  slatPos?: number;
  /** Symmetric spoiler panel position, 0..1 of full travel (speedbrake ~ SpoilerDefinition.speedbrakeFrac, lift dump 1). Roll spoilers follow the roll command and are not included. */
  spoilerPos?: number;
  /** One per AircraftDefinition.engines entry. */
  engines?: EngineRunState[];
  /** Cargo carried, kg, and its CG along body x, m (reference CG = 0). The airdrop hook: change these and mass, CG and inertia follow. */
  cargoMassKg?: number;
  cargoCgBodyX?: number;
  /** Cargo ramp and door, 0 (closed) .. 1 (airdrop position). */
  rampPos?: number;

  /** Bitmask of EntityFlag. */
  flags: EntityFlags;
}

/** One engine of a multi-engine aircraft (EntityState.engines). */
export interface EngineRunState {
  /** Fan speed N1, fraction of 100% (idle ~0.26). */
  n1: number;
  /** Thrust reverser: 0 stowed .. 1 deployed. */
  reverserPos: number;
  /** Failed (no thrust, windmilling). */
  failed: boolean;
  /** Net axial thrust this engine is making, N (negative in reverse). */
  thrustN: number;
}

// -----------------------------------------------------------------------------
// 5. Damage state — written by src/combat (hit resolution, subsystem damage
//    model), read by src/physics (flight model scales control authority /
//    engine output / gear availability accordingly) and by src/hud (warnings).
//    Kept in core.ts (rather than combat.ts) precisely because it is the one
//    shape both contracts/flight.ts (module 02) and contracts/combat.ts
//    (module 07) must agree on byte-for-byte without seeing each other's
//    contract file during drafting.
// -----------------------------------------------------------------------------

export interface ControlSurfaceHealth {
  /** 0..1 authority remaining. 1 = fully functional, 0 = surface destroyed/jammed at its last position. Scales max deflection AND max deflection rate. */
  elevonL: number;
  elevonR: number;
  rudder: number;
}

export interface DamageState {
  /** 0..1 overall airframe structural integrity. At 0 the airframe fails (module 02's integrator must treat this as an immediate crash/breakup event, not a divide-by-zero). */
  structurePct: number;
  /** 0..1. At 0, engine thrust output is forced to 0 (flameout/destroyed) regardless of throttle input. */
  engineHealthPct: number;
  controlSurfaces: ControlSurfaceHealth;
  /** false = hydraulic failure; flight model must freeze remaining-authority surfaces at their current position rather than driving them further, and FCS control laws degrade per 02's spec. */
  hydraulicsOk: boolean;
  /** true = active fuel leak; src/physics deducts extra fuel burn per 02's spec constant. */
  fuelLeak: boolean;
  /** 0..1. Scales radar detection range and lock-acquisition probability in src/combat and src/ai. */
  radarHealthPct: number;
  /** 0..1. At 0 the gear cannot be lowered (or collapses immediately on next touchdown if already down); flight model consults this before honouring PilotInputs.gearDown. */
  gearHealthPct: number;
}

// -----------------------------------------------------------------------------
// 6. Pilot input, and the Pilot interface both src/input (human) and src/ai
//    (AI) implement identically — the sim worker never knows which is which.
// -----------------------------------------------------------------------------

export interface PilotInputs {
  /** Exterior lights to show: EntityFlags light bits (LIGHT_FLAGS_MASK). Optional: absent means off. */
  lights?: number;
  /** [-1,1]. +1 = stick full aft = nose-up command. */
  pitch: number;
  /** [-1,1]. +1 = roll right command. */
  roll: number;
  /** [-1,1]. +1 = nose-right (rudder) command. */
  yaw: number;
  /** [0,1]. 0 = idle, 1 = full military power. */
  throttle: number;
  /** Afterburner detent commanded. Only effective while throttle === 1 (see 02's engine model). */
  afterburner: boolean;
  /** [0,1] wheel brake application (both mains together; no differential braking modelled). */
  brakes: number;
  /** Landing gear commanded down (true) or up (false). */
  gearDown: boolean;
  /** Speedbrake/airbrake commanded extended. */
  airbrake: boolean;
  /** Jettison all external drop tanks (level; jettisoning is idempotent). Optional: absent = false. */
  jettisonTanks?: boolean;
  /** Service key held (refuel + re-arm when stopped on a friendly stand or apron). Optional: absent = not held. */
  requestService?: boolean;
  /** Radar mode key held (edge-detected: cycles RWS <-> ACM). Optional: absent = not held. */
  radarModeCycle?: boolean;
  /** Countermeasure keys held (edge-detected: each press releases one flare / chaff program). Optional: absent = not held. */
  dispenseFlare?: boolean;
  dispenseChaff?: boolean;
  /** Targeting pod: slew rates (-1..1, + = right / up in the pod picture), zoom and track keys (edge-detected), laser key (held). Optional: absent = idle. */
  podSlewX?: number;
  podSlewY?: number;
  podZoom?: boolean;
  podTrack?: boolean;
  laser?: boolean;
  /** The pilot is moving the throttle this frame (keys/buttons held, slider dragged): disconnects the autothrottle. Optional: absent = no. */
  throttleActive?: boolean;
  /** Gun trigger held. */
  trigger: boolean;
  /** Missile launch commanded. Edge-triggered by the consumer (src/combat fires once per false→true transition, not once per tick held). */
  launch: boolean;
  /** Cycle to next carried weapon. Edge-triggered by the consumer. */
  cycleWeapon: boolean;
  /** Cycle to next radar/visual target. Edge-triggered by the consumer. */
  cycleTarget: boolean;
  /** Nose-wheel steering enabled (ground ops only). Omitted/undefined is treated as false. */
  nwsEnabled?: boolean;
  /**
   * Bypasses fcs.ts's alpha limiter (the g-command reduction that keeps alpha within
   * FcsLimits.maxAlphaRad/minAlphaRad) when true. Omitted/undefined is treated as false (limiter
   * active), matching every real FBW jet's default and every non-player pilot (AI never sets
   * this — see src/ai/pilotAi.ts). A player-facing Settings option ("AoA limiter") for pilots who
   * want to fly past the FBW-protected envelope and risk a real departure/stall instead of the
   * limiter holding them at the boundary. NOTE: src/aircraft/tejasAeroTables.ts's CL/CD/Cm tables
   * only cover alpha up to FcsLimits.maxAlphaRad (22deg) and clamp flat beyond it (see
   * src/math/table2d.ts's edge-clamping) — there is no modelled post-stall lift/moment dropoff,
   * so disabling this does not currently produce a classic "nose drops as CL collapses" stall
   * break; it lets alpha climb unbounded while the aero model keeps using the 22deg coefficients.
   */
  alphaLimiterDisabled?: boolean;
  /**
   * The pilot's control-rate settings (Settings -> Controls), multipliers, 0.5..1.5; absent = 1.
   * Roll scales the full-stick roll rate; pitch scales the g a given stick deflection commands
   * (full stick is still held to the g limits); yaw scales rudder per unit of input.
   */
  pitchRateScale?: number;
  rollRateScale?: number;
  yawRateScale?: number;
  /**
   * Flap lever position, 0 (up) .. FLAP_LEVER_MAX; clamped to the aircraft's detents. Aircraft
   * without flaps ignore it. Absent = 0.
   */
  flapLever?: number;
  /**
   * Thrust reverse held (aircraft with reversers). On the ground the reversers deploy and the
   * engines go to full reverse once deployed; in flight they go to idle reverse. Absent = false.
   */
  reverseThrust?: boolean;
  /** Cargo ramp/door commanded open. Absent = closed. */
  rampOpen?: boolean;
  /**
   * Fuel jettison switch on (aircraft with AircraftDefinition.fuelDump): fuel goes overboard at the
   * system's rate down to its floor while it is on. Level. Absent = off.
   */
  fuelDump?: boolean;
  /**
   * Airdrop release (aircraft with AircraftDefinition.airdrop and an airdrop load): a press drops
   * a stick of bundles off the open ramp. Edge-triggered; `launch` does the same on such an
   * aircraft (the release button). Absent = not pressed.
   */
  airdropRelease?: boolean;
}

/** Highest flap lever position (PilotInputs.flapLever): five positions, UP .. FULL. */
export const FLAP_LEVER_MAX = 4;

/** Aerodynamic/engine/nav telemetry for the aircraft a Pilot is flying, recomputed by src/physics every SIM_DT_SEC and handed to Pilot.update via PilotContext. */
export interface AircraftTelemetry {
  /** Indicated airspeed, m/s. */
  iasMps: number;
  /** True airspeed, m/s. */
  tasMps: number;
  mach: number;
  /** Altitude above mean sea level (world Y of position, since world origin Y=0 is defined as MSL; see 00-architecture.md), m. */
  altMslM: number;
  /** Altitude above the terrain directly below, m. */
  altAglM: number;
  /** Angle of attack, rad. See frame comment at top of file for the exact formula. */
  alphaRad: number;
  /** Sideslip, rad. See frame comment at top of file for the exact formula. */
  betaRad: number;
  /** Load factor along body +Y, g (1g = steady level flight). = dot(nonGravityForceBody, (0,1,0)) / (massKg * GRAVITY_MPS2). */
  gLoad: number;
  /** Heading, rad, [0, 2*PI). Extracted from `rot` per the Euler convention at the top of this file. */
  headingRad: number;
  /** Pitch, rad, + = nose up. */
  pitchRad: number;
  /** Roll, rad, + = right wing down. */
  rollRad: number;
  /** Vertical speed, m/s, + = climbing. */
  vspeedMps: number;
  fuelKg: number;
  /** 0..1, fuelKg / AircraftDefinition.maxFuelKg. */
  fuelFrac: number;
  /** 0..1, current thrust / max available static thrust at current altitude/Mach/throttle setting (military or afterburner as commanded). */
  thrustFrac: number;
  onGround: boolean;
  /** True when alphaRad has exceeded the aircraft's stall AoA (see 02/03's spec for the exact threshold and hysteresis). */
  stalled: boolean;
  /** Aircraft with configurable high lift: stall warning (stick shaker) — alpha past the 1.1 Vs alpha for the current flaps/slats/power. Absent on the fighters. */
  stallWarning?: boolean;
  /** Bitmask of TransportWarning (placard exceedances). Absent/0 = none. */
  limitWarnings?: number;
}

/** AircraftTelemetry.limitWarnings bits: placards exceeded. Warnings only; nothing breaks. */
export const TransportWarning = {
  FlapOverspeed: 1,
  GearOverspeed: 2,
  Overspeed: 4,
  ReverserOverspeed: 8,
  RampOverspeed: 16,
  OverG: 32,
} as const;

export const LockState = {
  None: 'none',
  Searching: 'searching',
  Tracking: 'tracking',
  Locked: 'locked',
} as const;
export type LockState = (typeof LockState)[keyof typeof LockState];
export const LockStateCode: Record<LockState, number> = { none: 0, searching: 1, tracking: 2, locked: 3 } as const;
export const LockStateByCode: readonly LockState[] = ['none', 'searching', 'tracking', 'locked'];

export const WeaponKind = {
  Gun: 'gun',
  IrMissile: 'ir_missile',
  RadarMissile: 'radar_missile',
  /** Unguided free-fall bomb (low-drag or retarded). */
  Bomb: 'bomb',
  /** Unguided rockets (fired from a pod). */
  Rocket: 'rocket',
  /** Laser- or GPS/INS-guided bomb (may have a rocket booster, e.g. HAMMER). */
  GuidedBomb: 'guided_bomb',
  /** Air-to-ground missile. */
  Agm: 'agm',
  /** Anti-radiation missile (homes on radar emissions). */
  Arm: 'arm',
} as const;
export type WeaponKind = (typeof WeaponKind)[keyof typeof WeaponKind];
export const WeaponKindCode: Record<WeaponKind, number> = { gun: 0, ir_missile: 1, radar_missile: 2, bomb: 3, rocket: 4, guided_bomb: 5, agm: 6, arm: 7 } as const;
export const WeaponKindByCode: readonly WeaponKind[] = ['gun', 'ir_missile', 'radar_missile', 'bomb', 'rocket', 'guided_bomb', 'agm', 'arm'];
/** Air-to-ground weapon kinds (the HUD shows ground-attack symbology when one is selected). */
export const isAirToGroundKind = (k: WeaponKind): boolean => k === 'bomb' || k === 'rocket' || k === 'guided_bomb' || k === 'agm' || k === 'arm';

/** Bitmask flags for HUD/RWR warnings. Combine with `|`; test with `&`. Stored as a plain number in SnapshotHud.WARNING_BITS (safe: all combinations fit well under 2^53). */
export const WarningBit = {
  Stall: 1 << 0,
  Overspeed: 1 << 1,
  OverG: 1 << 2,
  LowFuel: 1 << 3,
  GearUnsafe: 1 << 4,
  /** RWR: a hostile radar is tracking/illuminating this aircraft. */
  MissileLock: 1 << 5,
  /** RWR: a missile launch was detected against this aircraft. */
  MissileLaunch: 1 << 6,
  /** GPWS-style terrain closure warning. */
  TerrainPullUp: 1 << 7,
  EngineFire: 1 << 8,
  /** Gear/flap configuration inconsistent with current airspeed. */
  ConfigWarning: 1 << 9,
} as const;
export type WarningBits = number;

export const ContactSource = {
  Visual: 'visual',
  Radar: 'radar',
  Rwr: 'rwr',
} as const;
export type ContactSource = (typeof ContactSource)[keyof typeof ContactSource];

/** What a Pilot (human or AI) can know about another entity: sensor output, never ground truth beyond what the sensor model allows. Produced by src/combat's radar/visual detection logic, consumed by src/ai and src/hud. */
/** What the observer's systems have established a track is: IFF reply = friend; non-cooperative ID (radar signature) or visual = hostile. */
export const TrackIdentity = {
  Unknown: 'unknown',
  Friend: 'friend',
  Hostile: 'hostile',
} as const;
export type TrackIdentity = (typeof TrackIdentity)[keyof typeof TrackIdentity];

/** Air-to-air radar mode: range-while-search (wide search, track while scan), or dogfight (auto-lock the nearest non-friend in the HUD field). */
export const RadarMode = {
  Rws: 'rws',
  Acm: 'acm',
} as const;
export type RadarMode = (typeof RadarMode)[keyof typeof RadarMode];

export interface Contact {
  id: EntityId;
  team: Team;
  kind: EntityKind;
  /** Best current position estimate, world frame, m. */
  pos: Vec3Like;
  /** Best current velocity estimate, world frame, m/s. */
  vel: Vec3Like;
  rangeM: number;
  /** Bearing relative to observer heading, rad, [-PI, PI], + = right of nose. */
  bearingRad: number;
  /** Elevation relative to observer, rad, + = above observer's horizon. */
  elevationRad: number;
  /** Closure rate, m/s, + = closing (range decreasing). */
  closureMps: number;
  detectedBy: ContactSource;
  /** IFF resolved: true once the observer's systems have positively identified team. Contacts may exist with identified === false (e.g. a distant radar return of unknown team) — never used to infer team beyond what the sensor model allows; src/ai must not read `.team` on an unidentified contact as ground truth for weapons-free decisions (see 06's ROE rules). */
  identified: boolean;
  /** The track's identity (identified === (identity !== 'unknown')). Absent = derive from `identified`. */
  identity?: TrackIdentity;
  /** True while the track is coasting on memory (not detected this tick; position extrapolated). */
  memory?: boolean;
}

export interface CombatStatus {
  /** The selected store's weapon kind. */
  selectedWeapon: WeaponKind;
  /** The selected store (catalogue id, e.g. 'astra-mk1', 'gsh-23') and how many of it are left on the aircraft. Absent before the first combat update. */
  selectedStoreId?: string;
  selectedStoreCount?: number;
  /** The radar's mode, instrumented range and search half-angle (absent before the first sensor update). */
  radarMode?: RadarMode;
  radarMaxRangeM?: number;
  radarScanAzRad?: number;
  /** The loaded missiles' head-on maximum range at altitude (their profile envelope), m; 0 if none. For AI shot decisions and HUD cues. */
  irMissileRangeM?: number;
  radarMissileRangeM?: number;
  ammoGun: number;
  missilesIr: number;
  missilesRadar: number;
  lockState: LockState;
  lockedTargetId: EntityId | undefined;
  /** RWR: being illuminated/tracked by a hostile radar right now. */
  rwrWarning: boolean;
  /** RWR: a missile launch was detected against self and is still considered inbound. */
  missileInboundWarning: boolean;
  /** Chaff bundles and flares left. Absent before the first combat update. */
  chaff?: number;
  flares?: number;
  /** Air-to-ground sight (AgModeCode), predicted impact, the designated point (SPI), and the time
   *  figure (CCIP: time of flight; CCRP: time to release) and cross-track error (CCRP, m, + = right). */
  agMode?: number;
  agImpactWorld?: Vec3Like;
  spiValid?: boolean;
  spiWorld?: Vec3Like;
  agTimeSec?: number;
  agCrossTrackM?: number;
  /** The release cue (AgCueCode) and its AgCueFlag bits. */
  agCue?: number;
  agCueFlags?: number;
  /** Radar-warning receiver contacts (most recent first is not guaranteed): RWR_SYMBOLS code, world bearing (rad), 0 search / 1 tracking me / 2 missile guided at me, range (m). */
  rwr?: { symbol: number; bearingRad: number; state: number; rangeM: number }[];
  /** Targeting pod (PodFlag bits, point, field of view, slant range) and the guided weapon's launch zone (DlzCode). */
  podFlags?: number;
  podPoint?: Vec3Like;
  podFovDeg?: number;
  podRangeM?: number;
  dlz?: number;
  /**
   * World-space gun lead-computing-sight aim point for the current
   * `lockedTargetId`/selected contact, computed by src/combat's real
   * `computeLeadSolution` (contracts/combat.ts, module 07) — the same
   * gravity-drop-compensated ballistic solve that governs where the actual
   * bullet lands. src/core copies this straight into the Snapshot HUD
   * block's `PIPPER_*` fields (section 11) each tick so `src/hud` never
   * needs its own independent ballistics approximation. Meaningless
   * (undefined aim point) when `aimPointValid` is false.
   */
  aimPointWorld: Vec3Like;
  /** False when no gun target is selected or `computeLeadSolution` did not converge (see contracts/combat.ts's `LeadSolutionResult.valid`); `aimPointWorld` is then a stale/zero value the HUD must not draw. */
  aimPointValid: boolean;
}

/**
 * Everything a Pilot needs to decide the next PilotInputs. Constructed fresh
 * (into a reused, pooled object — no per-tick allocation) by src/core each
 * SIM_DT_SEC for every aircraft entity that has a Pilot attached (the human
 * player via src/input, every AI aircraft via src/ai).
 */
export interface PilotContext {
  self: EntityState;
  selfDamage: DamageState;
  telemetry: AircraftTelemetry;
  /** Sensor contacts visible to `self` this tick, most-threatening first (src/combat's ordering; src/ai must not re-sort by a different key unless its own spec says so). */
  contacts: readonly Contact[];
  combat: CombatStatus;
  sampler: HeightSampler;
  navDb: AirportNavDb;
  /** World-frame wind vector at `self`'s altitude, m/s. Same value src/physics used this tick to compute telemetry. */
  windWorldMps: Vec3Like;
  simTimeSec: number;
}

/**
 * Implemented by src/input (PlayerPilot, reading keyboard/mouse/gamepad/
 * touch) and by src/ai (AiPilot, running the tactical FSM). src/core calls
 * `update` on every Pilot-bearing aircraft entity once per SIM_DT_SEC and
 * feeds the result straight into that tick's flight-model step. MUST NOT
 * allocate: write into `out`'s existing fields, do not replace `out` itself.
 */
export interface Pilot {
  update(ctx: PilotContext, dtSec: number, out: PilotInputs): void;
}

// -----------------------------------------------------------------------------
// 7. Terrain height sampling — the ONE function shape both src/terrain
//    (implementer) and every consumer (src/physics for gear/ground contact,
//    src/ai for terrain avoidance, src/render for camera collision) share.
//    Pure and deterministic: same (seed, x, z) always yields the same
//    height, in any thread (main, sim worker, terrain worker, Node/vitest).
// -----------------------------------------------------------------------------

export interface HeightSampler {
  readonly seed: number;
  /** World Y (m) of the terrain surface at world (x, z). Pure function of (seed, x, z); no allocation. */
  heightAt(x: number, z: number): number;
  /** Writes the unit surface normal at world (x, z) into `out` and returns `out` (no allocation). */
  normalAt(x: number, z: number, out: Vec3Like): Vec3Like;
  /** Present only for terrains with a water surface: true where `heightAt` is the water surface rather than ground. Touching water is a crash. */
  isWaterAt?(x: number, z: number): boolean;
  /** Present only for terrains with a water surface: that surface's elevation, m MSL. */
  readonly waterLevelM?: number;
  /** Present only for terrains with a water surface: the ground (seabed/riverbed) height, ignoring the water. */
  groundHeightAt?(x: number, z: number): number;
  /**
   * Present only for terrains whose water bodies have their own levels (mountain lakes; then
   * `waterLevelM` is absent): the water surface at (x, z), -Infinity where there is none.
   */
  waterLevelAt?(x: number, z: number): number;
  /**
   * Present where airports flatten the ground. For a terrain mesh vertex grid of spacing ~reachM
   * over the box: undefined when no flatten zone comes within reachM of it, else a function giving
   * the lowest zone elevation whose flat disc lies within reachM of (x, z) (+Infinity where none).
   * The mesh clamps its vertices to it, so no coarse triangle spanning a pad's edge rises above
   * the pavement lying on it.
   */
  airfieldFloorNear?(minX: number, minZ: number, maxX: number, maxZ: number, reachM: number): ((x: number, z: number) => number) | undefined;
}

// -----------------------------------------------------------------------------
// 8. Airport nav database — read-only query surface used by src/hud (ILS
//    needles), src/ai (RTB/landing approach planning), src/ui (mission
//    select, airport editor preview) and src/core (spawning at a runway).
//    src/airport (module 05) owns the parser/validator that BUILDS the
//    concrete object implementing this interface from AirportLayout JSON;
//    everyone else only ever sees this narrow read interface.
// -----------------------------------------------------------------------------

export interface IlsInfo {
  frequencyMhz: number;
  /** Localiser course, rad, world heading convention (see top of file). */
  localiserHeadingRad: number;
  /** Glideslope angle above horizontal, rad (typically ILS_DEFAULT_GLIDESLOPE_RAD). */
  glideslopeAngleRad: number;
  localiserOriginPos: Vec3Like;
  glideslopeOriginPos: Vec3Like;
}

export interface RunwayInfo {
  id: string;
  /** World position of the landing threshold (touchdown zone start) for this runway direction. */
  thresholdPos: Vec3Like;
  /** Runway centerline heading FROM this threshold, rad, world heading convention. */
  headingRad: number;
  lengthM: number;
  widthM: number;
  /** MSL elevation at the threshold, m. */
  elevationM: number;
  ils?: IlsInfo;
}

export interface AirportInfo {
  id: string;
  name: string;
  referencePos: Vec3Like;
  elevationM: number;
  runways: readonly RunwayInfo[];
}

export interface AirportNavDb {
  getAirport(id: string): AirportInfo | undefined;
  listAirports(): readonly AirportInfo[];
  nearestAirport(pos: Vec3Like): AirportInfo | undefined;
  getRunway(airportId: string, runwayId: string): RunwayInfo | undefined;
}

// -----------------------------------------------------------------------------
// 9. Quality tiers and AI difficulty — shared enums referenced by UI, render,
//    hud, ai and core. See 00-architecture.md section "Quality tiers" for
//    the full table of what each tier controls; that table is normative,
//    this is just the type.
// -----------------------------------------------------------------------------

export const QualityTier = {
  Low: 'low',
  Medium: 'medium',
  High: 'high',
  Ultra: 'ultra',
} as const;
export type QualityTier = (typeof QualityTier)[keyof typeof QualityTier];

/** Display unit for the HUD airspeed tape (src/hud/tapes.ts's drawSpeedTape) — a presentation-only choice, never the wire unit (SnapshotHud.IAS_MPS is always m/s). */
export const SpeedUnit = {
  Mps: 'ms',
  Knots: 'kt',
} as const;
export type SpeedUnit = (typeof SpeedUnit)[keyof typeof SpeedUnit];

/**
 * How much help the HUD gives with air-to-ground aiming (Settings -> Gameplay): 'off' the release
 * cue in large letters only; 'cues' also its hint line and the release tone; 'full' also the
 * predicted impact as a ring on the ground and the bomb's fall drawn from the aircraft to it.
 */
export const AimingHelp = { Off: 'off', Cues: 'cues', Full: 'full' } as const;
export type AimingHelp = (typeof AimingHelp)[keyof typeof AimingHelp];

/**
 * Weather choice (Settings): a fixed preset, 'dynamic' (random weather that changes every few
 * minutes, blending smoothly), or 'off' (clear sky and calm air: no clouds, wind or turbulence).
 */
export const WeatherMode = {
  Off: 'off',
  Clear: 'clear',
  Hazy: 'hazy',
  Fog: 'fog',
  Overcast: 'overcast',
  Rain: 'rain',
  Dynamic: 'dynamic',
} as const;
export type WeatherMode = (typeof WeatherMode)[keyof typeof WeatherMode];

export const AiDifficulty = {
  Rookie: 'rookie',
  Veteran: 'veteran',
  Ace: 'ace',
} as const;
export type AiDifficulty = (typeof AiDifficulty)[keyof typeof AiDifficulty];

// -----------------------------------------------------------------------------
// 10. World / mission configuration. `terrain` and `airports` are generic
//     because core.ts (the root) cannot import contracts/terrain.ts or
//     contracts/airport.ts (leaf contracts may only import core+math, never
//     the reverse — see 00-architecture.md "Contract-file rules"). src/core
//     (module 10, which imports everything) instantiates these generics as
//     `WorldConfig<TerrainParams, AirportLayout>` / `Mission<TerrainParams,
//     AirportLayout>` using the real types from contracts/terrain.ts and
//     contracts/airport.ts. Modules 04/05 must NOT depend on this generic
//     shape to learn their own field names; it exists only so src/core can
//     hold a `WorldConfig`/`Mission` value without a contract cycle.
// -----------------------------------------------------------------------------

export interface WorldConfig<TTerrain = unknown, TAirport = unknown> {
  /** Master seed. Terrain noise, AI PRNG streams, and any other seeded randomness all derive sub-seeds from this via src/math's PRNG utilities — never reseed independently from wall-clock time. */
  seed: number;
  terrain: TTerrain;
  airports: readonly TAirport[];
}

export interface WeatherConfig {
  /** World-frame wind vector at a nominal reference altitude, m/s. */
  windWorldMps: Vec3Like;
  /** Gust magnitude added as PRNG-driven noise on top of windWorldMps, m/s. */
  gustMps: number;
  /** 0..1 turbulence intensity scalar (see 02's spec for how it perturbs the flight model). */
  turbulence: number;
  /**
   * Air temperature offset from ISA, K (ISA+dT): the same pressure at each altitude, a different
   * temperature, so a hot day has thinner air (density altitude) and a higher speed of sound.
   * Absent = 0 (standard day).
   */
  isaDeviationK?: number;
}

export const MissionObjectiveKind = {
  DestroyAllHostiles: 'destroy_all_hostiles',
  Land: 'land',
  ReachWaypoint: 'reach_waypoint',
  SurviveTime: 'survive_time',
  /** Ground objectives (params: contracts/ground.ts GroundObjectiveKind). */
  DestroyGroup: 'destroy_group',
  DestroyStructures: 'destroy_structures',
  ProtectGroup: 'protect_group',
  SuppressGroup: 'suppress_group',
  CloseRunway: 'close_runway',
  ProtectStructures: 'protect_structures',
} as const;
export type MissionObjectiveKind = (typeof MissionObjectiveKind)[keyof typeof MissionObjectiveKind];

export interface MissionObjective {
  id: string;
  kind: MissionObjectiveKind;
  description: string;
  /** Kind-specific parameters, e.g. { waypointX, waypointY, waypointZ } or { seconds: 300 }. Each kind's exact keys are fixed by 12-verification.md's acceptance tests. */
  params: Readonly<Record<string, number | string>>;
}

export interface MissionAiFlight {
  id: string;
  /** References an AircraftDefinition.id (contracts/aircraft.ts). Kept as a plain string here for the same reason WorldConfig is generic. */
  aircraftId: string;
  team: Team;
  difficulty: AiDifficulty;
  startAirportId?: string;
  startRunwayId?: string;
  startPos?: Vec3Like;
  startHeadingRad?: number;
  startSpeedMps?: number;
  /** Number of aircraft in this flight (formation), >= 1. */
  count: number;
  /** Airport this flight considers "home" for Rtb/Land (contracts/ai.ts's `AiPilotSpawnParams.homeAirportId`/`homeRunwayId`, module 06). Omitted means the AI falls back to `navDb.nearestAirport`. */
  homeAirportId?: string;
  homeRunwayId?: string;
  /** Patrol anchor/radius for this flight while in TacticalState.Patrol (contracts/ai.ts). Required, per module 06's own contract, unless every non-leader member of this flight is given a formation slot (formation index > 0 always follows the flight's own index-0 leader — see 10-core-worker.md section 4.2). */
  patrolCenterWorld?: Vec3Like;
  patrolRadiusM?: number;
  /** The flight's store fit: a LoadoutPreset.id of `aircraftId`, or a custom station -> store fit (takes precedence). Absent = the type's default loadout. */
  loadoutId?: string;
  loadout?: Readonly<Record<string, { store: string; count: number }>>;
  /** A strike / SEAD sortie: each aircraft of the flight attacks targets[i] (wrapping). */
  strike?: MissionStrikeTask;
  /**
   * A target drone (training): it only flies its patrol orbit (at `patrolCenterWorld`, its start
   * altitude, `droneSpeedMps`), never fights, defends or goes home, and is drawn as a drone.
   */
  drone?: boolean;
  /**
   * A duellist (Dogfight now): veterans and aces turn hard after the target at full power, keep
   * after it when it is out of sight, and defend better against missiles. A rookie flies as usual. Absent: the normal AI.
   */
  duel?: boolean;
  /** Flown by another player in their own browser (a friend duel, src/core/remotePlayer.ts), not by the AI. One per mission. */
  remote?: boolean;
  /** A drone's orbit speed, m/s (default 150). */
  droneSpeedMps?: number;
}

/** An AI flight's air-to-ground sortie (it carries the stores for it: see `loadoutId`). */
export interface MissionStrikeTask {
  /** Aim points on the ground, one per aircraft of the flight (wrapping). */
  targets: readonly { x: number; z: number }[];
  /** Ingress altitude, m MSL (default 6000), or a low-level ingress this high over the terrain, m. */
  ingressAltM?: number;
  lowLevelAglM?: number;
  /** Stand-off weapons: release inside this range, m (default 30 km). */
  standoffM?: number;
}

export interface MissionPlayerStart {
  airportId?: string;
  runwayId?: string;
  /** Start parked on this parking spot of `airportId` (e.g. inside a hardened shelter), nose out, stationary. Takes precedence over runwayId. */
  parkingSpotId?: string;
  /** The player's aircraft type (AircraftDefinition.id). Absent = the Tejas Mk1A. */
  aircraftId?: string;
  /** The player's store fit (LoadoutPreset.id of that aircraft). Absent = its default loadout. */
  loadoutId?: string;
  /**
   * A custom store fit, station id -> store and count; takes precedence over `loadoutId`. Checked
   * against the aircraft's stations (src/aircraft/loadout.ts): entries a station cannot carry are dropped.
   */
  loadout?: Readonly<Record<string, { store: string; count: number }>>;
  /** Internal fuel at the start, 0..1 of `maxFuelKg` (drop tanks always start full). Absent = full. */
  fuelFrac?: number;
  /** Cargo carried at the start, kg (aircraft with AircraftDefinition.massModel; clamped to its maxCargoKg). Absent = none. */
  cargoKg?: number;
  /** Engines failed at the start (indices into AircraftDefinition.engines), for engine-out practice. Absent = none. */
  failedEngines?: readonly number[];
  /**
   * An airdrop load rigged in the hold (aircraft with AircraftDefinition.airdrop): `bundles` CDS
   * bundles of `bundleKg` each, dropped `stick` at a time. Their mass is cargo (it counts in
   * `cargoKg`; absent cargoKg = bundles x bundleKg). `reserve`: once the rigged bundles are gone, a
   * release still drops a stick of light reserve bundles (a mission that must never run out).
   */
  airdrop?: AirdropLoad;
  pos?: Vec3Like;
  headingRad?: number;
  speedMps?: number;
}

/**
 * Mission.dropApproach: a beam down to the drop height over a DZ. The localiser runs along
 * `courseRad` (world heading, flown towards the DZ); the glidepath rises at `glideDeg` back from the
 * point `heightAglM` above the DZ.
 */
export interface DropApproach {
  pos: { x: number; z: number };
  groundM: number;
  courseRad: number;
  glideDeg: number;
  heightAglM: number;
  /** How far out the needles show, m. */
  rangeM: number;
}

/** MissionPlayerStart.airdrop. */
export interface AirdropLoad {
  bundles: number;
  bundleKg: number;
  /** Bundles per release (one pass), >= 1. */
  stick: number;
  reserve?: boolean;
}

export interface Mission<TTerrain = unknown, TAirport = unknown> {
  id: string;
  name: string;
  world: WorldConfig<TTerrain, TAirport>;
  playerStart: MissionPlayerStart;
  aiFlights: readonly MissionAiFlight[];
  /** Ground units the mission places (contracts/ground.ts). Absent = none. */
  groundGroups?: readonly MissionGroundGroup[];
  weather: WeatherConfig;
  objectives: readonly MissionObjective[];
  /** The planned route (navigation steerpoints, flown in order). Absent = none. */
  route?: readonly RouteWaypoint[];
  /** An airdrop approach: a localiser and glidepath to a drop zone, shown on the HUD's ILS needles (src/core/dropBeam.ts). */
  dropApproach?: DropApproach;
}

/**
 * One steerpoint of a mission's planned route. The HUD steers to the active one; it moves on to the
 * next when the aircraft passes within ROUTE_CAPTURE_M (or passes it abeam).
 */
export interface RouteWaypoint {
  /** e.g. "IP", "TGT", "Canal bridge". */
  name: string;
  pos: { x: number; z: number };
  /** Planned altitude, m MSL (shown with the steerpoint). */
  altM?: number;
  /** Planned time over this steerpoint, s of mission time (the HUD shows early/late). */
  tot?: number;
  /**
   * A target steerpoint: when it becomes active its coordinates are loaded as the designated
   * point (SPI). `aimPoints` are pre-planned aim points for GPS weapons, one per weapon released in
   * turn (default: the steerpoint itself).
   */
  target?: boolean;
  aimPoints?: readonly { x: number; z: number }[];
}

/** A route steerpoint is passed within this horizontal distance (or abeam within ROUTE_ABEAM_M). */
export const ROUTE_CAPTURE_M = 2000;
export const ROUTE_ABEAM_M = 6000;

// -----------------------------------------------------------------------------
// 11. Snapshot binary layout. The sim worker writes ONE Float64Array of
//     length SNAPSHOT_FLOATS per emitted frame (SNAPSHOT_HZ times/sec) and
//     transfers its underlying ArrayBuffer to the main thread. A single
//     homogeneous Float64Array is used for ALL positions (deliberately
//     simplifying the brief's literal "float64 player / float32 others"
//     idea — see 00-architecture.md "Floating origin" for the justification:
//     the sim keeps everything in absolute float64; converting to
//     camera-relative float32 for Three.js is entirely src/render's job at
//     consume time, so the wire format stays simple and uniform).
//
//     Layout (all offsets are FLOAT indices into the Float64Array, i.e.
//     `buffer[OFFSET]`, not byte offsets):
//
//       [0 .. HEADER_FLOATS)                                    header
//       [HEADER_FLOATS .. HEADER_FLOATS + MAX_ENTITIES*ENTITY_STRIDE)   entity blocks (fixed-size region; only the first header.entityCount blocks are valid/meaningful)
//       [HEADER_FLOATS + MAX_ENTITIES*ENTITY_STRIDE .. SNAPSHOT_FLOATS) HUD block (one, for the player)
//
//     The region size is fixed at MAX_ENTITIES regardless of how many
//     entities are actually alive, so the sim worker can pre-allocate a
//     small POOL of SNAPSHOT_BUFFER_POOL_SIZE same-size ArrayBuffers once
//     at init and round-robin them (no per-frame allocation). The main
//     thread MUST transfer a buffer back via a `releaseBuffer` message
//     (see WorkerMessage section) once it has copied what it needs out of
//     it, or the pool will starve.
// -----------------------------------------------------------------------------

/** Hard cap on simultaneously alive entities (aircraft + missiles + bullets + effects + ground units combined). Sized generously; see 00-architecture.md performance section for the suggested per-kind budget. */
export const MAX_ENTITIES = 528;

export const SnapshotHeader = {
  /** Monotonically increasing sim tick counter (integer, increments by 1 every SIM_DT_SEC). */
  TICK_OFFSET: 0,
  /** Seconds since sim start (float). */
  SIM_TIME_SEC_OFFSET: 1,
  /** Number of valid entity blocks that follow, 0..MAX_ENTITIES. */
  ENTITY_COUNT_OFFSET: 2,
  /** Index (0..entityCount-1) of the local player's entity block, or -1 if none. */
  PLAYER_INDEX_OFFSET: 3,
} as const;
/** Number of floats in the header region. */
export const HEADER_FLOATS = 4;

export const SnapshotEntity = {
  ID: 0,
  KIND: 1, // EntityKindCode
  TEAM: 2,
  POS_X: 3,
  POS_Y: 4,
  POS_Z: 5,
  ROT_X: 6,
  ROT_Y: 7,
  ROT_Z: 8,
  ROT_W: 9,
  VEL_X: 10,
  VEL_Y: 11,
  VEL_Z: 12,
  OMEGA_X: 13,
  OMEGA_Y: 14,
  OMEGA_Z: 15,
  ALIVE: 16, // 0 or 1
  HP: 17,
  FUEL_KG: 18,
  ELEVON_L: 19,
  ELEVON_R: 20,
  RUDDER: 21,
  GEAR_POS: 22,
  THROTTLE: 23,
  AFTERBURNER_ON: 24, // 0 = out; lit: the reheat stage, (0, 1] (never 0 while lit)
  FLAGS: 25, // EntityFlags bitmask
  /** Aircraft: its carried stores, packed per station (packStoreSlot), slots 0-3; missile: its store code (STORE_IDS). */
  STORES: 26,
  /** Aircraft: stations 4-7 of its stores (same packing). */
  STORES_B: 27,
  /** Transports: flaps, slats, spoilers, ramp, 0..1 each (packUnits4); 0 on the fighters. */
  HIGH_LIFT: 28,
  /** Transports: per-engine N1 and reverser, up to 4 engines (packEngines); 0 on the fighters. */
  ENGINES: 29,
} as const;
/** Floats per entity block. Keep in sync with the field count above (30). */
export const ENTITY_STRIDE = 30;

/** Four 0..1 values in one snapshot float (8 bits each; exact in a float64). */
export function packUnits4(a: number, b: number, c: number, d: number): number {
  const q = (v: number): number => Math.round(Math.min(1, Math.max(0, v)) * 255);
  return q(a) + 256 * (q(b) + 256 * (q(c) + 256 * q(d)));
}
/** Inverse of packUnits4, into out[0..3]. */
export function unpackUnits4(v: number, out: number[]): number[] {
  let r = Math.max(0, Math.round(v));
  for (let i = 0; i < 4; i++) { out[i] = (r % 256) / 255; r = Math.floor(r / 256); }
  return out;
}
/** Up to four engines' N1 and reverser position (0..1, 6 bits each: 48 bits, exact in a float64). */
export function packEngines(n1: readonly number[], rev: readonly number[]): number {
  let v = 0, k = 1;
  for (let i = 0; i < 4; i++) {
    const q = (x: number | undefined): number => Math.round(Math.min(1, Math.max(0, x ?? 0)) * 63);
    v += k * (q(n1[i]) + 64 * q(rev[i]));
    k *= 4096;
  }
  return v;
}
/** Inverse of packEngines, into n1[0..3] and rev[0..3]. */
export function unpackEngines(v: number, n1: number[], rev: number[]): void {
  let r = Math.max(0, Math.round(v));
  for (let i = 0; i < 4; i++) {
    const e = r % 4096;
    r = Math.floor(r / 4096);
    n1[i] = (e % 64) / 63;
    rev[i] = Math.floor(e / 64) / 63;
  }
}

/**
 * Store ids (src/catalog) by code: the codes the snapshot's STORES field carries. 0 = nothing.
 * Append only (codes are positions).
 */
export const STORE_IDS: readonly string[] = [
  '', 'asraam', 'r-73', 'derby', 'astra-mk1', 'tank-1200l', 'tank-725l',
  'python-5', 'derby-er', 'pl-5e', 'aim-9m', 'sd-10a', 'aim-120c', 'pl-15e',
  'hsld-450', 'hsld-250', 'hsld-250r', 'b8m1',
  'litening', 'griffin-lgb', 'hammer-250',
  'ly-80-msl', 'hq-9-msl', 'fm-90-msl', 'anza-mk3',
  'rudram-1', 'saaw',
  'mk-82', 'mk-82-se', 'mar-1', 'akash-msl', 'spyder-derby', 'mrsam-msl',
  'tank-800l', 'el-l-8222',
  // An airdrop bundle (CDS, A-22 container) falling from a transport's ramp: an effect entity.
  'cds-bundle',
];

/** How a station carries its stores: one on the pylon, a twin missile rail, or a multiple ejector rack (bombs). */
export const StoreRack = { Single: 0, TwinRail: 1, MultiRack: 2 } as const;
export type StoreRack = (typeof StoreRack)[keyof typeof StoreRack];

/**
 * An aircraft's stores ride in two snapshot fields, STORES (slots 0-3) and STORES_B (slots 4-7): one
 * slot per station, in the order of its AircraftDefinition.stations with the gun skipped. Slot k is
 * `field / 8192^(k mod 4) mod 8192` (13 bits, so four fit under 2^53): store code (bits 0-6, up to
 * 127 store types), stores left (bits 7-10, 0..15), StoreRack (bits 11-12).
 */
export const MAX_STORE_SLOTS = 8;
export const STORE_SLOTS_PER_FIELD = 4;
export const STORE_SLOT_RADIX = 8192;
export const MAX_STORE_CODE = 127;
export const MAX_STORE_SLOT_COUNT = 15;
export const packStoreSlot = (code: number, count: number, rack: StoreRack): number =>
  (code & MAX_STORE_CODE) + 128 * Math.min(MAX_STORE_SLOT_COUNT, Math.max(0, count)) + 2048 * rack;
/** Slot k's 13 bits from an aircraft's two packed fields. */
export const storeSlotAt = (packedA: number, packedB: number, k: number): number =>
  Math.floor((k < STORE_SLOTS_PER_FIELD ? packedA : packedB) / Math.pow(STORE_SLOT_RADIX, k % STORE_SLOTS_PER_FIELD)) % STORE_SLOT_RADIX;
export const storeSlotCode = (slot: number): number => slot & MAX_STORE_CODE;
export const storeSlotCount = (slot: number): number => (slot >> 7) & MAX_STORE_SLOT_COUNT;
export const storeSlotRack = (slot: number): StoreRack => ((slot >> 11) & 3) as StoreRack;
export const storeSlotTwin = (slot: number): boolean => storeSlotRack(slot) === StoreRack.TwinRail;
/** Packs per-station slots (packStoreSlot values, at most MAX_STORE_SLOTS) into the two fields. */
export function packStoreSlots(slots: readonly number[], out: { a: number; b: number }): { a: number; b: number } {
  out.a = 0;
  out.b = 0;
  for (let k = 0; k < slots.length && k < MAX_STORE_SLOTS; k++) {
    const v = slots[k]! * Math.pow(STORE_SLOT_RADIX, k % STORE_SLOTS_PER_FIELD);
    if (k < STORE_SLOTS_PER_FIELD) out.a += v;
    else out.b += v;
  }
  return out;
}

/** Float index (from the start of the WHOLE buffer) of entity block `i`'s field `field`. `field` is one of the SnapshotEntity.* offsets above. */
export const entityFieldOffset = (entityIndex: number, field: number): number =>
  HEADER_FLOATS + entityIndex * ENTITY_STRIDE + field;

/** Float index (from the start of the whole buffer) where the fixed-size entity region ends and the HUD block begins. */
export const HUD_BLOCK_START = HEADER_FLOATS + MAX_ENTITIES * ENTITY_STRIDE;

export const SnapshotHud = {
  IAS_MPS: 0,
  TAS_MPS: 1,
  MACH: 2,
  ALT_MSL_M: 3,
  ALT_AGL_M: 4,
  AOA_RAD: 5,
  BETA_RAD: 6,
  G_LOAD: 7,
  HEADING_RAD: 8,
  PITCH_RAD: 9,
  ROLL_RAD: 10,
  VSPEED_MPS: 11,
  FUEL_KG: 12,
  THRUST_FRAC: 13,
  GEAR_POS: 14,
  /** WeaponKindCode of the currently selected weapon. */
  WEAPON_IDX: 15,
  /** EntityId of the current target, or NO_ENTITY_ID. */
  TARGET_ID: 16,
  TARGET_RANGE_M: 17,
  /** + = closing. */
  CLOSURE_MPS: 18,
  /** LockStateCode. */
  LOCK_STATE: 19,
  /** WarningBits bitmask. */
  WARNING_BITS: 20,
  /** Normalised localiser deviation, [-1,1], see ILS_LOC_FULL_SCALE_DEG. 0 if no ILS tuned. */
  ILS_LOC: 21,
  /** Normalised glideslope deviation, [-1,1], see ILS_GS_FULL_SCALE_DEG. 0 if no ILS tuned. */
  ILS_GS: 22,
  /** World-space gun lead-computing-sight aim point, x/y/z. Copied by src/core from that tick's player `CombatStatus.aimPointWorld` (see section 4). 0 when `PIPPER_VALID` is 0. */
  PIPPER_X: 23,
  PIPPER_Y: 24,
  PIPPER_Z: 25,
  /** 0 or 1; mirrors `CombatStatus.aimPointValid`. */
  PIPPER_VALID: 26,
  /** Fuel remaining in attached drop tanks, kg, or -1 when none are attached. */
  TANK_FUEL_KG: 27,
  /** ServiceStateCode: ground refuel/re-arm on a friendly stand or apron. */
  SERVICE_STATE: 28,
  /** Fuel (internal + drop tanks) as a fraction of full, 0..1, while servicing. */
  SERVICE_FUEL_FRAC: 29,
  /** Re-arming progress, 0..1, while servicing. */
  SERVICE_ARM_FRAC: 30,
  /** RadarModeCode of the player's radar. */
  RADAR_MODE: 31,
  /** The player's radar: instrumented range and search half-angle in azimuth. */
  RADAR_MAX_RANGE_M: 32,
  RADAR_SCAN_AZ_RAD: 33,
  /** Number of valid entries in the track list at TRACKS_BASE. */
  TRACK_COUNT: 34,
  /** Autopilot: AutopilotFlag bits, then the heading/altitude/vertical-speed/speed bugs and the
   *  autothrottle's lever position (the HUD's throttle follows it while the A/T is engaged). */
  AP_FLAGS: 35,
  AP_HDG_RAD: 36,
  AP_ALT_M: 37,
  AP_VS_MPS: 38,
  AP_SPD_MPS: 39,
  AP_THROTTLE: 40,
  /** The selected store's code (STORE_IDS; 0 = the gun or nothing), the number of it left, and the gun's rounds left. */
  SELECTED_STORE: 41,
  SELECTED_COUNT: 42,
  GUN_ROUNDS: 43,
  /** Chaff bundles and flares left. */
  CHAFF: 44,
  FLARES: 45,
  /** Air-to-ground sight: AgModeCode; predicted impact (CCIP) x/y/z; designated point (SPI) x/y/z and
   *  1/0; time (CCIP time of flight / CCRP time to release, s); CCRP cross-track error, m (+ = right). */
  AG_MODE: 46,
  CCIP_X: 47,
  CCIP_Y: 48,
  CCIP_Z: 49,
  SPI_X: 50,
  SPI_Y: 51,
  SPI_Z: 52,
  SPI_VALID: 53,
  AG_TIME_SEC: 54,
  AG_CROSS_M: 55,
  /** Targeting pod: PodFlag bits; its point x/y/z; field of view (deg); slant range (m); the
   *  selected guided weapon's launch zone (DlzCode). */
  POD_FLAGS: 56,
  POD_X: 57,
  POD_Y: 58,
  POD_Z: 59,
  POD_FOV_DEG: 60,
  POD_RANGE_M: 61,
  DLZ: 62,
  /** Number of radar-warning receiver contacts at RWR_BASE (SnapshotRwr entries). */
  RWR_COUNT: 63,
  /** Start of the player's track list: MAX_SNAPSHOT_TRACKS entries of SNAPSHOT_TRACK_STRIDE floats (SnapshotTrack). */
  TRACKS_BASE: 64,
} as const;

/** SnapshotHud.AP_FLAGS bits. */
export const AutopilotFlag = {
  Engaged: 1,
  Autothrottle: 2,
  /** Vertical mode is VS (else ALT). */
  VsMode: 4,
  /** In VS mode, heading towards the altitude bug (it will be captured). */
  AltArmed: 8,
  /** Recently disconnected (the HUD flashes AP OFF / A/T OFF). */
  ApOffFlash: 16,
  AtOffFlash: 32,
  /** Bugs worth showing (engaged, or preset by the pilot). */
  HdgBug: 64,
  AltBug: 128,
  SpdBug: 256,
} as const;

/** A pilot command to the autopilot (SimCommand 'autopilot'). Deltas are SI: rad, m, m/s. */
export type AutopilotAction =
  | { type: 'toggleAp' }
  | { type: 'toggleAt' }
  | { type: 'adjust'; target: 'hdg' | 'alt' | 'vs' | 'spd'; delta: number };

/** The player's radar/visual tracks carried in the snapshot HUD block (nearest first). */
export const MAX_SNAPSHOT_TRACKS = 32;
export const SNAPSHOT_TRACK_STRIDE = 8;
/** Field offsets within one snapshot track entry. */
export const SnapshotTrack = {
  ID: 0,
  X: 1,
  Y: 2,
  Z: 3,
  VX: 4,
  VZ: 5,
  /** TrackIdentityCode. */
  IDENTITY: 6,
  /** SnapshotTrackFlag bits. */
  FLAGS: 7,
} as const;
export const TrackIdentityCode: Readonly<Record<TrackIdentity, number>> = { unknown: 0, friend: 1, hostile: 2 };
export const SnapshotTrackFlag = {
  Memory: 1,
  Designated: 2,
  Locked: 4,
} as const;
export const RadarModeCode: Readonly<Record<RadarMode, number>> = { rws: 0, acm: 1 };

/** Floats in the HUD block (fields above plus the track list). */
/** Radar-warning receiver contacts after the track list: MAX_RWR_CONTACTS entries of SNAPSHOT_RWR_STRIDE floats. */
export const MAX_RWR_CONTACTS = 12;
export const SNAPSHOT_RWR_STRIDE = 4;
export const RWR_BASE = SnapshotHud.TRACKS_BASE + MAX_SNAPSHOT_TRACKS * SNAPSHOT_TRACK_STRIDE;
/** One RWR entry: symbol code (RWR_SYMBOLS), world bearing to the emitter (rad), state (0 search, 1 track, 2 launch), range (m). */
export const SnapshotRwr = { SYMBOL: 0, BEARING_RAD: 1, STATE: 2, RANGE_M: 3 } as const;
/** RWR symbols by code: search radar, early warning, LY-80, HQ-9, FM-90, AAA fire control, JF-17, F-16, Tejas, other fighter, Akash, SPYDER, MR-SAM. Append only. */
export const RWR_SYMBOLS: readonly string[] = ['', 'S', 'EW', 'L8', '9', 'FM', 'A', 'J', 'F', 'T', 'AI', 'AK', 'SP', 'MR', 'D'];
/** Further HUD fields after the RWR list (SnapshotHudExt offsets from HUD_EXT_BASE). */
export const HUD_EXT_BASE = RWR_BASE + MAX_RWR_CONTACTS * SNAPSHOT_RWR_STRIDE;
export const SnapshotHudExt = {
  /** Active route steerpoint index (-1: no route / route flown), and its position (y = ground). */
  ROUTE_INDEX: 0,
  ROUTE_X: 1,
  ROUTE_Y: 2,
  ROUTE_Z: 3,
  /** Time-over-target: the next steerpoint with a planned time (index, -1 none) and how late the
   *  aircraft will be there at its current groundspeed along the route, s (negative = early). */
  TOT_INDEX: 4,
  TOT_DELTA_SEC: 5,
  /** Groundspeed that would make the planned time, m/s (0 = none). */
  TOT_GS_MPS: 6,
  /** Ground-collision avoidance: the least terrain clearance of a recovery started now (roll wings level, 5 g pull), m; GCAS_NO_THREAT_M when nothing is near. */
  GCAS_CLEARANCE_M: 7,
  /** Air-to-ground release cue (AgCueCode) and its AgCueFlag bits: what the pilot does next. */
  AG_CUE: 8,
  AG_CUE_FLAGS: 9,
  /** The ground-map radar's list (air-to-ground stores selected): count, then MAX_GROUND_CONTACTS
   *  entries of SNAPSHOT_GROUND_STRIDE floats (SnapshotGround) from GROUND_BASE. */
  /** Transports: the flap lever (detent index, 0 = UP) and the flaps' position in detent units
   *  (fractional while travelling); -1 for both on aircraft without flaps. */
  FLAP_LEVER: 10,
  FLAP_POS: 11,
  GROUND_COUNT: 12,
  GROUND_BASE: 13,
} as const;
/** The ground-map list carried in the HUD block: briefed aim points first, then contacts nearest first. */
export const MAX_GROUND_CONTACTS = 16;
export const SNAPSHOT_GROUND_STRIDE = 4;
/** Field offsets within one ground-map entry: world x/z, GroundMapKind, SnapshotGroundFlag bits. */
export const SnapshotGround = { X: 0, Z: 1, KIND: 2, FLAGS: 3 } as const;
export const SnapshotGroundFlag = { Designated: 1, Briefed: 2 } as const;
/** What a ground-map contact is (the symbol on the radar page). */
export const GroundMapKind = { Vehicle: 0, Armor: 1, AirDefence: 2, Radar: 3, Structure: 4, Briefed: 5 } as const;
/**
 * The airdrop fields, after the ground-map list (offsets from HUD_EXT_BASE + HUD_AIRDROP_OFFSET):
 * bundles left in the hold, and AirdropStateCode.
 */
export const HUD_AIRDROP_OFFSET = SnapshotHudExt.GROUND_BASE + MAX_GROUND_CONTACTS * SNAPSHOT_GROUND_STRIDE;
export const SnapshotHudAirdrop = { LEFT: 0, STATE: 1 } as const;
/** No airdrop load; loaded, ramp not open (safe); ramp open (armed: the release button drops a stick). */
export const AirdropStateCode = { None: 0, Safe: 1, Armed: 2 } as const;
export const HUD_EXT_FLOATS = HUD_AIRDROP_OFFSET + 2;
export const GCAS_NO_THREAT_M = 99999;
export const HUD_BLOCK_FLOATS = HUD_EXT_BASE + HUD_EXT_FLOATS;

/** SnapshotHud.POD_FLAGS bits (the targeting pod's; `Jammer`: a self-protection jammer pod is carried and jamming). */
export const PodFlag = { Carried: 1, PointValid: 2, PointTrack: 4, Designating: 8, Laser: 16, Masked: 32, Jammer: 64 } as const;
/** SnapshotHud.DLZ: no guided weapon selected / no designated point; out of range; in range. */
export const DlzCode = { None: 0, OutOfRange: 1, InRange: 2 } as const;

/** SnapshotHud.AG_MODE: no air-to-ground sight; CCIP pipper (no valid solution = off the ground); CCRP (a designated point). */
export const AgModeCode = { None: 0, Ccip: 1, Ccrp: 2 } as const;

/**
 * SnapshotHudExt.AG_CUE: the release cue, the next thing the pilot does with the selected
 * air-to-ground store (src/combat/weaponStation.ts updateAgCue):
 *   Designate: no target and the pipper is beyond the sight field (T: target, or dive for CCIP);
 *   Ccip: the pipper is in view (put it on the target and release); Dive: rockets, pipper beyond view;
 *   Steer: CCRP, off the release track (cross-track error, + = steer right); Hold: on track, hold
 *   release; Releasing: holding, the computer drops at the release point; Release: at the release
 *   point; Away: just released; Passed: the release point is behind (turn round for another pass).
 */
export const AgCueCode = { None: 0, Designate: 1, Ccip: 2, Dive: 3, Steer: 4, Hold: 5, Releasing: 6, Release: 7, Away: 8, Passed: 9 } as const;
/** SnapshotHudExt.AG_CUE_FLAGS bits: the CCIP pipper is pinned at the edge of the sight field; the release button is held. */
export const AgCueFlag = { PipperLimited: 1, LaunchHeld: 2 } as const;
/**
 * The air-to-ground sight's field below the flight path, rad (in the 3D cockpit the ground stays in
 * view over the nose, through the HUD glass, to about this far below the flight path marker). A
 * predicted impact further below than this is off the HUD: the pipper is pinned on this edge (on the way to the impact point), the
 * target key steps through the ground-map targets instead of designating at the pipper, and the
 * release button designates the ground under the pinned pipper (delayed release, then CCRP).
 */
export const AG_SIGHT_FIELD_RAD = (11 * Math.PI) / 180;

/**
 * Ground service state (SnapshotHud.SERVICE_STATE): None = not on a friendly stand/apron or not
 * stopped; Available = stopped at idle on one (press the service key); Servicing = refuelling and
 * re-arming; Complete = full and re-armed (shown until the aircraft moves).
 */
export const ServiceStateCode = {
  None: 0,
  Available: 1,
  Servicing: 2,
  Complete: 3,
} as const;

/** Total length, in floats, of one snapshot ArrayBuffer's Float64Array view. */
export const SNAPSHOT_FLOATS = HEADER_FLOATS + MAX_ENTITIES * ENTITY_STRIDE + HUD_BLOCK_FLOATS;
/** Total length, in bytes, of one snapshot ArrayBuffer (Float64Array is 8 bytes/element). */
export const SNAPSHOT_BYTES = SNAPSHOT_FLOATS * 8;
/** Number of pre-allocated snapshot buffers the sim worker round-robins to avoid per-frame allocation. */
export const SNAPSHOT_BUFFER_POOL_SIZE = 3;

// -----------------------------------------------------------------------------
// 12. Simulation events — discrete, non-per-tick occurrences the sim worker
//     reports alongside (not inside) the snapshot stream, for src/hud (toast/
//     warnings), src/render (spawn a fx), and src/ui (debrief log).
// -----------------------------------------------------------------------------

export interface ExplosionEvent {
  type: 'explosion';
  pos: Vec3Like;
  radiusM: number;
  causedBy?: EntityId;
  /** Velocity of what blew up (an aircraft): its wreckage carries it on. */
  vel?: Vec3Like;
}
export interface MissileLaunchEvent {
  type: 'missileLaunch';
  shooterId: EntityId;
  missileId: EntityId;
  weapon: WeaponKind;
  /** Where it left from (air-defence launches; absent for aircraft). */
  pos?: Vec3Like;
}
export interface GunFireEvent {
  type: 'gunFire';
  shooterId: EntityId;
  pos: Vec3Like;
  dir: Vec3Like;
  /** The muzzle on the shooter's airframe (body frame, m), for an aircraft's gun: the renderer puts the flash there on the jet as drawn. */
  posBody?: Vec3Like;
}
export interface HitEvent {
  type: 'hit';
  targetId: EntityId;
  sourceId: EntityId;
  /** Damage applied to targetId's DamageState.structurePct this hit, 0..1. */
  damage: number;
  weapon: WeaponKind;
  pos: Vec3Like;
}
export interface KillEvent {
  type: 'kill';
  targetId: EntityId;
  sourceId: EntityId | undefined;
}
export interface TouchdownEvent {
  type: 'touchdown';
  entityId: EntityId;
  /** Vertical speed at touchdown, m/s, positive magnitude (i.e. descent rate, not signed vspeed). */
  vspeedMps: number;
  pos: Vec3Like;
}
export interface CrashEvent {
  type: 'crash';
  entityId: EntityId;
  pos: Vec3Like;
}
export interface LockAcquiredEvent {
  type: 'lockAcquired';
  observerId: EntityId;
  targetId: EntityId;
  weapon: WeaponKind;
}
export interface LockLostEvent {
  type: 'lockLost';
  observerId: EntityId;
  targetId: EntityId;
}
export interface WarningEvent {
  type: 'warning';
  entityId: EntityId;
  /** One WarningBit value (not a combined mask). */
  bit: number;
  /** true = warning became active this tick, false = it cleared. */
  active: boolean;
}

/**
 * `success`/`failure` = the mission's objectives were mechanically evaluated
 * to a win/loss (see `MissionEndedEvent`); `aborted` = the player quit/
 * reloaded before either outcome was reached (src/ui's own bookkeeping,
 * never emitted by src/core itself as a `MissionEndedEvent.outcome`).
 * Canonical home for this union: `contracts/ui.ts`'s own `MissionOutcome`
 * (module 11) MUST use these exact same three string values — it is
 * duplicated there only because `core.ts` (the root contract) cannot import
 * a leaf contract; see `00-architecture.md` section 9 for this project's
 * general pattern for a shape spanning two non-core modules.
 */
export const MissionOutcome = {
  Success: 'success',
  Failure: 'failure',
  Aborted: 'aborted',
} as const;
export type MissionOutcome = (typeof MissionOutcome)[keyof typeof MissionOutcome];

export interface MissionEndedEvent {
  type: 'missionEnded';
  outcome: MissionOutcome;
  /** `MissionObjective.id` values `World` evaluated as complete this mission. */
  objectivesCompleted: readonly string[];
  objectivesTotal: number;
}

export type SimEvent =
  | ExplosionEvent
  | MissileLaunchEvent
  | GunFireEvent
  | HitEvent
  | KillEvent
  | TouchdownEvent
  | CrashEvent
  | LockAcquiredEvent
  | LockLostEvent
  | WarningEvent
  | CountermeasureEvent
  | StoreImpactEvent
  | TargetStateEvent
  | GroundKillEvent
  | GroundImpactEvent
  | RunwayCraterEvent
  | RunwayClosedEvent
  | AirdropReleaseEvent
  | AirdropLandedEvent
  | MissionEndedEvent;

/** A stick of airdrop bundles has been released off an aircraft's ramp (they leave one by one). */
export interface AirdropReleaseEvent {
  type: 'airdropRelease';
  entityId: EntityId;
  /** 1-based count of sticks this aircraft has released. */
  stickId: number;
  /** Bundles in the stick. */
  count: number;
  pos: Vec3Like;
  iasMps: number;
  aglM: number;
  /** Light reserve bundles (the rigged load was gone). */
  reserve: boolean;
}

/** One bundle of a stick reached the ground. */
export interface AirdropLandedEvent {
  type: 'airdropLanded';
  /** The aircraft that dropped it. */
  entityId: EntityId;
  stickId: number;
  /** 0-based place in its stick, and the stick's size. */
  index: number;
  count: number;
  pos: Vec3Like;
  /** Speed at impact, m/s. */
  impactMps: number;
  /** Hit too hard (the canopy was not open in time, or failed): the load is lost. */
  destroyed: boolean;
}

/** A flare or chaff bundle released by an aircraft (for the renderer; the sim flies the decoy itself). */
export interface CountermeasureEvent {
  type: 'countermeasure';
  entityId: EntityId;
  kind: 'flare' | 'chaff';
  pos: Vec3Like;
  vel: Vec3Like;
}

/**
 * A jettisoned store (a drop tank) reached the ground or water: the renderer's dust or splash, and
 * a fuel flash for a tank that still had fuel in it. It carries no warhead and damages nothing.
 */
export interface StoreImpactEvent {
  type: 'storeImpact';
  pos: Vec3Like;
  /** Mass at impact (shell + fuel left), kg; and the fuel part of it. */
  massKg: number;
  fuelKg: number;
  speedMps: number;
  water: boolean;
}

// -----------------------------------------------------------------------------
// 13. Worker message protocol. Four one-directional message flows:
//       MainToSimMessage      main thread  -> sim worker
//       SimToMainMessage      sim worker   -> main thread
//       MainToTerrainMessage  main thread  -> terrain worker
//       TerrainToMainMessage  terrain worker -> main thread
//     Every message is a discriminated union on `type`, posted as the sole
//     argument to `postMessage` (with the listed fields as the transfer
//     list where noted). src/core owns both `sim.worker.ts` and the main-
//     thread-side dispatch in `src/main.ts`; src/terrain owns
//     `terrain.worker.ts`.
// -----------------------------------------------------------------------------

// ---- main -> sim worker ----

export interface SimInitMessage {
  type: 'init';
  mission: Mission;
  qualityTier: QualityTier;
  /** Load the mission but hold the clock (one snapshot is still sent so the scene can be drawn and terrain streamed); a 'pause' false command starts it. */
  startPaused?: boolean;
}
export interface SimInputMessage {
  type: 'input';
  /** Entity the input applies to — normally the player's aircraft id. */
  entityId: EntityId;
  inputs: PilotInputs;
}
export type SimCommand =
  | { kind: 'spawn'; entityKind: EntityKind; team: Team; pos: Vec3Like; headingRad: number; aircraftDefId?: string }
  | { kind: 'reset' }
  | { kind: 'loadMission'; mission: Mission }
  | { kind: 'setDifficulty'; entityId: EntityId; difficulty: AiDifficulty }
  | { kind: 'pause'; paused: boolean }
  | { kind: 'autopilot'; action: AutopilotAction };
export interface SimCommandMessage {
  type: 'command';
  command: SimCommand;
}
/** Returns a previously-transferred snapshot buffer to the sim worker's pool. See section 11. */
export interface SimReleaseBufferMessage {
  type: 'releaseBuffer';
  buffer: ArrayBuffer;
}
/** A friend duel: a state from the other player's browser (src/core/remotePlayer.ts checks it). */
export interface SimDuelInMessage {
  type: 'duel';
  msg: unknown;
}
export type MainToSimMessage = SimInitMessage | SimInputMessage | SimCommandMessage | SimReleaseBufferMessage | SimDuelInMessage;

// ---- sim worker -> main ----

export interface SimReadyMessage {
  type: 'ready';
}
export interface SimSnapshotMessage {
  type: 'snapshot';
  /** Transferable. Float64Array-backed; layout per section 11. */
  buffer: ArrayBuffer;
}
export interface SimEventsMessage {
  type: 'events';
  events: readonly SimEvent[];
  tick: number;
}
/** A friend duel: this player's state, to send to the other browser. */
export interface SimDuelOutMessage {
  type: 'duel';
  msg: object;
}
export type SimToMainMessage = SimReadyMessage | SimSnapshotMessage | SimEventsMessage | SimDuelOutMessage;

// ---- main -> terrain worker ----

export interface TerrainRequestChunkMessage {
  type: 'requestChunk';
  chunkX: number;
  chunkZ: number;
  lod: number;
  requestId: number;
}
export interface TerrainCancelMessage {
  type: 'cancel';
  requestId: number;
}
export type MainToTerrainMessage = TerrainRequestChunkMessage | TerrainCancelMessage;

// ---- terrain worker -> main ----

export interface TerrainChunkReadyMessage {
  type: 'chunkReady';
  requestId: number;
  chunkX: number;
  chunkZ: number;
  lod: number;
  /** Transferable. Float32Array of interleaved x,y,z. */
  positions: ArrayBuffer;
  /** Transferable. Float32Array of interleaved nx,ny,nz. */
  normals: ArrayBuffer;
  /** Transferable. Uint32Array triangle indices. */
  indices: ArrayBuffer;
  /**
   * Optional scenery for this chunk (roads, settlement ground, trees, buildings), all transferable
   * Float32/Uint32 buffers. Layout: contracts/terrain.ts ChunkFeatures (same field names, as ArrayBuffers).
   */
  features?: {
    decalPositions: ArrayBuffer;
    decalAttribs: ArrayBuffer;
    decalIndices: ArrayBuffer;
    treeMatrices: ArrayBuffer[];
    treeColors: ArrayBuffer[];
    buildingMatrices: ArrayBuffer;
    buildingColors: ArrayBuffer;
    domeMatrices: ArrayBuffer;
    houseMatrices: ArrayBuffer;
    houseColors: ArrayBuffer;
  };
}
export type TerrainToMainMessage = TerrainChunkReadyMessage;
