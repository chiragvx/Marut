/**
 * src/core/world.ts — implements `World`/`CreateWorld` (contracts/sim.ts
 * section 8). Owns all entity state, the per-tick step order, warning-bit
 * evaluation, wind/atmosphere construction, touchdown/crash detection,
 * mission loading and player/AI bookkeeping. See 10-core-worker.md section
 * 4.1-4.9 for the full algorithm this file follows.
 */

import { Quat } from '../math';
import {
  AIRCRAFT_MODEL_MASK,
  AIRCRAFT_MODEL_SHIFT,
  EntityFlag,
  ServiceStateCode,
  MAX_SNAPSHOT_TRACKS,
  SNAPSHOT_TRACK_STRIDE,
  SnapshotTrack,
  SnapshotTrackFlag,
  TrackIdentityCode,
  RadarModeCode,
  EntityKind,
  GRAVITY_MPS2,
  MissionObjectiveKind,
  MissionOutcome,
  NO_ENTITY_ID,
  WarningBit,
  WeaponKindCode,
  LockStateCode,
  MAX_STORE_SLOTS,
  STORE_IDS,
  StoreRack,
  MAX_RWR_CONTACTS,
  SNAPSHOT_RWR_STRIDE,
  SnapshotRwr,
  packStoreSlot,
  packStoreSlots,
  HUD_BLOCK_START,
  HUD_EXT_BASE,
  GroundMapKind,
  MAX_GROUND_CONTACTS,
  SNAPSHOT_GROUND_STRIDE,
  SnapshotGround,
  SnapshotGroundFlag,
  SnapshotHudExt,
  HUD_AIRDROP_OFFSET,
  SnapshotHudAirdrop,
  AirdropStateCode,
  GCAS_NO_THREAT_M,
  ROUTE_CAPTURE_M,
  ROUTE_ABEAM_M,
} from '../contracts/core';
import type {
  AiDifficulty,
  AircraftTelemetry,
  CombatStatus,
  DamageState,
  EntityId,
  EntityState,
  Mission,
  MissionObjective,
  Pilot,
  PilotContext,
  PilotInputs,
  RunwayInfo,
  SimEvent,
  Vec3Like,
} from '../contracts/core';
import {
  DEFAULT_ENTITY_POOL_CAPACITY,
  EVENT_QUEUE_CAPACITY,
  WARNING_GEAR_UNSAFE_AGL_M,
  WARNING_GEAR_UNSAFE_MAX_IAS_MPS,
  WARNING_GEAR_UNSAFE_SINK_MPS,
  WARNING_LOW_FUEL_FRAC,
  WARNING_OVER_G_NEG,
  WARNING_OVER_G_POS,
  WARNING_OVERSPEED_IAS_MPS,
  WARNING_OVERSPEED_MACH,
  WARNING_TERRAIN_PULLUP_AGL_M,
  WARNING_TERRAIN_PULLUP_SINK_MPS,
  TERRAIN_IMPACT_PENETRATION_M,
} from '../contracts/sim';
import type {
  AiFormationSlotLike,
  AiPilotSpawnParamsLike,
  CreateWorld,
  EntityPoolCapacity,
  SimEnvironment,
  SnapshotHudView,
  SpawnSpec,
  World,
  WorldDependencies,
} from '../contracts/sim';
import { createEntityPoolInternal, unpackEntityId } from './entityPool';
import type { AirportLayout } from '../contracts/airport';
import type { WorldEntityPool } from './entityPool';
import { resetFcsTrimState } from '../physics';
import { createEngineStates, n1ForLever } from '../physics/engines';
import type { WorldCombatTickContext } from './combatContext';
import { isaAtmosphereInto } from './atmosphere';
import type { IsaAtmosphereResult } from './atmosphere';
import { createWindState, stepWind } from './wind';
import type { WindState } from './wind';
import { createEventQueue } from './eventQueue';
import { JettisonedStores } from './jettisonedStores';
import { Airdrops, type AirdropStatus } from './airdrop';
import { subSeed } from './seed';
import { RemotePlayer, isDuelState } from './remotePlayer';
import { writeSnapshot as writeSnapshotBuffer } from './snapshotWriter';
import { computeIlsDeviation, forwardWorldInto, rightWorldInto } from './hudTelemetry';
import { dropBeamAt, newDropBeamState } from './dropBeam';
import type { CombatPortWithAirDefence, CombatPortWithBriefing, CombatPortWithContacts, CombatPortWithGroundMap, CombatPortWithRearm, CombatPortWithStores } from './combatContext';
import { GCAS_WARN_CLEARANCE_M, gcasClearanceM } from './gcas';
import { applyAutopilotAction, autopilotFlags, createAutopilotState, stepAutopilot, type AutopilotState } from './autopilot';
import { getAircraftDefinition, getLoadout, loadoutTanks, resolveLoadout, type TankLoad } from '../aircraft';
import { GroundTargetSet, RunwayDamage, addAirbaseStructures, placeGroundGroups } from '../ground';
import { SITE_TEMPLATES } from '../catalog';
import type { AdSiteSpec, AdUnitSpec } from '../combat';
import { GROUND_MAP_MATCH_M } from '../combat/groundMap';
import { GROUND_TYPE_IDS, GroundFlag, GroundObjectiveKind, TargetStateCode } from '../contracts/ground';
import type { LoadoutPreset, StationDef } from '../contracts/aircraft';
import { FUEL_TANKS, WEAPONS } from '../catalog';
import type { AutopilotAction } from '../contracts/core';

const SIM_DT_SEC_LOCAL = 1 / 120; // avoid importing SIM_DT_SEC just to re-derive it; core.ts already fixes this at 1/120 (SIM_HZ)

/**
 * Vertical clearance added to `runway.elevationM` when spawning an aircraft ON a runway (gear
 * down — see spawnAircraftOnly's `startOnGround`), so the wheels rest AT the ground surface
 * (zero initial gear-leg penetration) rather than already deep inside it.
 *
 * Derivation, tied to tejasGeometry.ts's actual GearDefinition data (all three legs share
 * `posBodyM.y`, then -1.1, now -1.7): a spawn at `elevationM + 0.5` (the original, pre-this-fix value) put the
 * wheel-contact reference point at `elevationM + 0.5 - 1.1 = elevationM - 0.6`, i.e. 0.6m BELOW
 * `env.groundElevationM` (which equals `elevationM` inside the airport's flatten zone) — a
 * `penetrationM` of 0.6m against a max gear-leg travel of only 0.28-0.35m
 * (GearDefinition.maxCompressionM), so EVERY leg started already past its hard-stop threshold
 * on tick one. With GEAR_HARD_STOP_STIFFNESS_MULTIPLIER=20x and springNPerM up to 450000 N/m,
 * that computed out to roughly 6.5 MN of combined reaction force at spawn — around 70x the
 * airframe's own weight — violently launching and typically tumbling the aircraft (confirmed
 * live: AoA already -48 to -50deg within 0.5s of launch, no player input given). This bug was
 * DORMANT before gearPos was fixed to start at 1 for ground spawns (see spawnAircraftOnly's own
 * doc comment) — with gear starting retracted, computeGearLeg always short-circuited to zero
 * force, so this force path never actually fired until that earlier fix exposed it.
 *
 * `elevationM - posBodyM.y` (i.e. `elevationM + 1.7`) is the exact zero-penetration point; this
 * lets gravity settle the gear into its natural, well-damped static compression (well within
 * travel — a rough static estimate is on the order of 0.1m) over the first few ticks instead of
 * either freefalling from a large gap (this project's earlier, now-fixed "always retracted"
 * failure mode) or slamming straight into the hard stop (this one).
 *
 * NOT aircraft-generic (FlightModelPort exposes no way to query gear geometry from World, and
 * this project currently only ever spawns 'tejas-mk1') — revisit if/when a second aircraft type
 * with different gear geometry is added.
 */
const RUNWAY_SPAWN_CLEARANCE_M = 1.7;

/**
 * The resting spawn height above the pavement for one aircraft type: its deepest wheel's body-frame
 * depth below the CG (the same zero-penetration point as RUNWAY_SPAWN_CLEARANCE_M, which is the
 * Tejas value: a C-17's wheels hang 4.5 m below its CG, and spawning it at 1.7 m buried the gear past
 * its hard stop: a crash on the first tick).
 */
function groundSpawnClearanceM(aircraftDefId: string): number {
  const gear = getAircraftDefinition(aircraftDefId)?.gear;
  if (!gear || gear.length === 0) return RUNWAY_SPAWN_CLEARANCE_M;
  return Math.max(...gear.map((g) => -g.posBodyM.y));
}

/** The aircraft the player flies unless the mission names another (MissionPlayerStart.aircraftId). */
const PLAYER_DEFAULT_AIRCRAFT_ID = 'tejas-mk1a';

/** Ground service: empty-to-full refuelling time and full re-arming time, s (compressed from real life). */
const REFUEL_FULL_SEC = 40;
const REARM_SEC = 20;
/** Above this height (m, reference point above the ground) no airframe hard point can reach the ground: skip the per-point terrain samples. */
const AIRFRAME_CONTACT_CHECK_AGL_M = 7;
/** How close to a parking spot counts as "on the stand", m. */
const SERVICE_SPOT_RADIUS_M = 15;

/** Stands (parking spots) and aprons of the mission's friendly or neutral bases, where the player can be serviced. */
function buildServiceZones(mission: Mission): { spots: { x: number; z: number }[]; aprons: { x: number; z: number }[][] } {
  const spots: { x: number; z: number }[] = [];
  const aprons: { x: number; z: number }[][] = [];
  for (const a of (mission.world.airports ?? []) as readonly Partial<AirportLayout>[]) {
    if (a.side === 'hostile') continue;
    for (const p of a.parkingSpots ?? []) spots.push({ x: p.worldX, z: p.worldZ });
    for (const ap of a.aprons ?? []) if ((ap.kind ?? 'apron') === 'apron') aprons.push(ap.points.map((q) => ({ x: q.worldX, z: q.worldZ })));
  }
  return { spots, aprons };
}

/** A parking spot of one of the mission's airports (layouts as loaded by src/core/missions), or undefined. */
function findParkingSpot(mission: Mission, airportId: string, spotId: string): { x: number; z: number; headingRad: number; elevationM: number } | undefined {
  const airports = (mission.world.airports ?? []) as readonly Partial<AirportLayout>[];
  const a = airports.find((x) => x.id === airportId);
  const p = a?.parkingSpots?.find((x) => x.id === spotId);
  if (!a || !p || a.elevationM === undefined) return undefined;
  return { x: p.worldX, z: p.worldZ, headingRad: p.headingRad, elevationM: a.elevationM };
}

function defaultPilotInputs(): PilotInputs {
  return {
    pitch: 0,
    roll: 0,
    yaw: 0,
    throttle: 0,
    afterburner: false,
    brakes: 0,
    gearDown: true,
    airbrake: false,
    trigger: false,
    launch: false,
    cycleWeapon: false,
    cycleTarget: false,
    nwsEnabled: false,
    alphaLimiterDisabled: false,
    jettisonTanks: false,
    pitchRateScale: 1,
    rollRateScale: 1,
    yawRateScale: 1,
  };
}

function zeroTelemetry(): AircraftTelemetry {
  return {
    iasMps: 0,
    tasMps: 0,
    mach: 0,
    altMslM: 0,
    altAglM: 0,
    alphaRad: 0,
    betaRad: 0,
    gLoad: 0,
    headingRad: 0,
    pitchRad: 0,
    rollRad: 0,
    vspeedMps: 0,
    fuelKg: 0,
    fuelFrac: 0,
    thrustFrac: 0,
    onGround: false,
    stalled: false,
  };
}

function defaultCombatStatus(): CombatStatus {
  return {
    selectedWeapon: 'gun',
    ammoGun: 0,
    missilesIr: 0,
    missilesRadar: 0,
    lockState: 'none',
    lockedTargetId: undefined,
    rwrWarning: false,
    missileInboundWarning: false,
    aimPointWorld: { x: 0, y: 0, z: 0 },
    aimPointValid: false,
  };
}

function zeroEnvironment(): SimEnvironment {
  return {
    airDensityKgM3: 1.225,
    soundSpeedMps: 340.29,
    windWorldMps: { x: 0, y: 0, z: 0 },
    gravityMps2: GRAVITY_MPS2,
    groundElevationM: 0,
    groundNormalWorld: { x: 0, y: 1, z: 0 },
  };
}

/** Per-aircraft bookkeeping World keeps alongside the pool's own EntityState/DamageState. */
interface AircraftRecord {
  aircraftDefId: string;
  inputs: PilotInputs;
  telemetry: AircraftTelemetry;
  combat: CombatStatus;
  env: SimEnvironment;
  atmosphereScratch: IsaAtmosphereResult;
  activeWarningBits: number;
  wasOnGround: boolean;
  wasStructureAlive: boolean;
  pilotCtx: PilotContext | undefined; // only AI aircraft get a reused PilotContext
  /** AI aircraft: the mission's fit for its flight (the player's comes from playerStart). Absent = the type's default. */
  loadout?: LoadoutPreset;
}

const EMPTY_CONTACTS: readonly [] = [];

class WorldImpl implements World {
  private readonly deps: WorldDependencies;
  private readonly poolCapacity: EntityPoolCapacity;
  private pool: WorldEntityPool;
  private readonly aircraft = new Map<EntityId, AircraftRecord>();
  private readonly pilots = new Map<EntityId, Pilot>();
  private readonly eventQueue = createEventQueue(EVENT_QUEUE_CAPACITY);

  private tickInternal = 0;
  private simTimeSecInternal = 0;
  private pausedInternal = false;
  private missionSeedInternal = 0;
  private mission: Mission | undefined;
  private playerEntityIdInternal: EntityId = NO_ENTITY_ID;
  private missionEndedThisLoad = false;
  private hostileAircraftIds = new Set<EntityId>();
  /** Ground targets (units + airbase structures) and the ground-unit entities that mirror them. */
  private ground = new GroundTargetSet();
  /** The mission's runways and their craters. */
  private runways = new RunwayDamage();
  /** The player's active route steerpoint (mission.route index; route.length once flown, -1 without a route), and the target steerpoint last loaded as the SPI. */
  private routeIndex = -1;
  private briefedRouteIndex = -1;
  /** AI strike aircraft whose weapon system still has to be armed for the sortie (target point). */
  private readonly pendingStrikeArm = new Map<EntityId, Vec3Like>();
  /** Ground-collision check (player): the last recovery clearance, when it runs next, how long PULL UP is held. */
  private gcasClearance = GCAS_NO_THREAT_M;
  private gcasDueSec = 0;
  private gcasHoldSec = 0;
  private readonly groundUnits: { id: EntityId; key: number }[] = [];
  private airDefence: { sites: AdSiteSpec[]; units: AdUnitSpec[] } = { sites: [], units: [] };
  private windState: WindState = createWindState(0);
  private windWorldMpsScratch: Vec3Like = { x: 0, y: 0, z: 0 };
  private readonly combatCtx: WorldCombatTickContext;
  /** A friend duel's other jet, and the player's own missiles in flight (they are sent to it). */
  private remote: RemotePlayer | undefined;
  private readonly ownMissiles = new Set<EntityId>();
  private readonly hudScratch: SnapshotHudView = {
    iasMps: 0, tasMps: 0, mach: 0, altMslM: 0, altAglM: 0, aoaRad: 0, betaRad: 0, gLoad: 0,
    headingRad: 0, pitchRad: 0, rollRad: 0, vspeedMps: 0, fuelKg: 0, thrustFrac: 0, gearPos: 0,
    weaponIdx: 0, selectedStore: 0, selectedCount: 0, gunRounds: 0, chaff: 0, flares: 0, agMode: 0, ccipX: 0, ccipY: 0, ccipZ: 0, spiX: 0, spiY: 0, spiZ: 0, spiValid: 0, agTimeSec: 0, agCrossM: 0, podFlags: 0, podX: 0, podY: 0, podZ: 0, podFovDeg: 0, podRangeM: 0, dlz: 0, targetId: NO_ENTITY_ID, targetRangeM: 0, closureMps: 0, lockState: 0,
    warningBits: 0, ilsLoc: 0, ilsGs: 0, pipperX: 0, pipperY: 0, pipperZ: 0, pipperValid: 0, tankFuelKg: -1,
    serviceState: 0, serviceFuelFrac: 0, serviceArmFrac: 0,
    radarMode: 0, radarMaxRangeM: 0, radarScanAzRad: 0, trackCount: 0, tracks: new Float64Array(MAX_SNAPSHOT_TRACKS * SNAPSHOT_TRACK_STRIDE),
    rwrCount: 0, rwr: new Float64Array(MAX_RWR_CONTACTS * SNAPSHOT_RWR_STRIDE),
  };
  private readonly ilsScratch = { loc: 0, gs: 0 };
  private readonly ilsTry = { loc: 0, gs: 0 };
  private readonly dropBeam = newDropBeamState();
  /** The player's autopilot, and the inputs it hands the flight model (the pilot's, with its overrides). */
  private ap: AutopilotState = createAutopilotState();
  private readonly apInputs: PilotInputs = defaultPilotInputs();
  private readonly trackOrderScratch: number[] = [];
  private readonly fwdScratch: Vec3Like = { x: 0, y: 0, z: 0 };
  private readonly rightScratch: Vec3Like = { x: 0, y: 0, z: 0 };
  // Step 9 (mission objective evaluation) runs every tick until the mission
  // ends — src/core's step loop is a 120 Hz hot path (00-architecture.md
  // section 2/13), so this is a reused, .length-reset array rather than a
  // fresh `string[]` literal on every stepOnce() call.
  private readonly completedObjectivesScratch: string[] = [];
  /** Ground service (refuel + re-arm) of the player on a friendly stand or apron. */
  private readonly service = { state: 0, fuelFrac: 0, armFrac: 0, active: false, prevHeld: false };
  private serviceZones: { spots: { x: number; z: number }[]; aprons: { x: number; z: number }[][] } = { spots: [], aprons: [] };
  /** Drop tanks falling after a jettison (effect entities, flown as rigid bodies). */
  private readonly jettisoned = new JettisonedStores();
  private jettisonSerial = 0;
  private readonly jettisonEnv = { windWorldMps: { x: 0, y: 0, z: 0 } as Vec3Like, gravityMps2: GRAVITY_MPS2 };
  /** Airdrop loads in the holds and the bundles falling from them (src/core/airdrop.ts). */
  private readonly airdrops = new Airdrops();
  private readonly airdropEnv = { windWorldMps: { x: 0, y: 0, z: 0 } as Vec3Like, gravityMps2: GRAVITY_MPS2, gustMps: 0, simTimeSec: 0, seed: 0 };
  private airdropSeed = 0;
  private readonly airdropStatus: AirdropStatus = { loaded: false, left: 0, armed: false };

  constructor(deps: WorldDependencies) {
    this.deps = deps;
    this.poolCapacity = deps.entityPoolCapacity ?? DEFAULT_ENTITY_POOL_CAPACITY;
    this.pool = createEntityPoolInternal(this.poolCapacity);
    const self = this;
    this.combatCtx = {
      get liveCount() {
        return self.pool.liveCount;
      },
      liveAt(denseIndex: number): EntityState {
        return self.pool.liveAt(denseIndex);
      },
      getDamage(id: EntityId): DamageState | undefined {
        return self.pool.getDamage(id);
      },
      getCombatStatus(id: EntityId): CombatStatus | undefined {
        return self.aircraft.get(id)?.combat;
      },
      spawn(spec: SpawnSpec): EntityId {
        return self.spawnEntity(spec);
      },
      despawn(id: EntityId): void {
        self.despawnEntity(id);
      },
      get sampler() {
        return self.deps.sampler;
      },
      get simTimeSec() {
        return self.simTimeSecInternal;
      },
      get missionSeed() {
        return self.missionSeedInternal;
      },
      get windWorldMps() {
        return self.windWorldMpsScratch;
      },
      get playerId() {
        return self.playerEntityIdInternal;
      },
      getInputs(id: EntityId): PilotInputs | undefined {
        return self.aircraft.get(id)?.inputs;
      },
      isRemote(id: EntityId): boolean {
        return self.remote?.id === id;
      },
      getAltAglM(id: EntityId): number {
        return self.aircraft.get(id)?.telemetry.altAglM ?? 0;
      },
      getAircraftDefId(id: EntityId): string | undefined {
        return self.aircraft.get(id)?.aircraftDefId;
      },
      get ground(): GroundTargetSet {
        return self.ground;
      },
      get runways(): RunwayDamage {
        return self.runways;
      },
      get airDefence(): { sites: readonly AdSiteSpec[]; units: readonly AdUnitSpec[] } {
        return self.airDefence;
      },
      getLoadout(id: EntityId): LoadoutPreset | undefined {
        const rec = self.aircraft.get(id);
        if (!rec) return undefined;
        return id === self.playerEntityIdInternal ? self.playerLoadout(rec.aircraftDefId) : rec.loadout;
      },
    };
  }

  // ---- readonly getters ----
  get tick(): number {
    return this.tickInternal;
  }
  get simTimeSec(): number {
    return this.simTimeSecInternal;
  }
  get paused(): boolean {
    return this.pausedInternal;
  }
  get missionSeed(): number {
    return this.missionSeedInternal;
  }

  // ---- mission loading ----

  loadMission(mission: Mission): void {
    this.internalReset();
    this.mission = mission;
    this.ap = createAutopilotState();
    this.missionSeedInternal = mission.world.seed;
    this.windState = createWindState(subSeed(this.missionSeedInternal, 'wind'));
    this.airdropSeed = subSeed(this.missionSeedInternal, 'airdrop');
    this.serviceZones = buildServiceZones(mission);

    // Player.
    const ps = mission.playerStart;
    let playerPos: Vec3Like;
    let playerHeadingRad: number;
    let playerSpeedMps: number;
    let playerStartOnGround: boolean;
    const spot = ps.airportId !== undefined && ps.parkingSpotId !== undefined ? findParkingSpot(mission, ps.airportId, ps.parkingSpotId) : undefined;
    if (spot) {
      playerPos = { x: spot.x, y: spot.elevationM + groundSpawnClearanceM(ps.aircraftId ?? PLAYER_DEFAULT_AIRCRAFT_ID), z: spot.z };
      playerHeadingRad = spot.headingRad;
      playerSpeedMps = 0;
      playerStartOnGround = true;
    } else if (ps.airportId !== undefined && ps.runwayId !== undefined) {
      const runway = this.deps.navDb.getRunway(ps.airportId, ps.runwayId);
      if (runway) {
        const fwd = forwardWorldInto(runway.headingRad, this.fwdScratch);
        playerPos = { x: runway.thresholdPos.x + fwd.x * 200, y: runway.elevationM + groundSpawnClearanceM(ps.aircraftId ?? PLAYER_DEFAULT_AIRCRAFT_ID), z: runway.thresholdPos.z + fwd.z * 200 };
        playerHeadingRad = runway.headingRad;
        playerSpeedMps = ps.speedMps ?? 0;
        playerStartOnGround = true;
      } else {
        playerPos = ps.pos ?? { x: 0, y: 1000, z: 0 };
        playerHeadingRad = ps.headingRad ?? 0;
        playerSpeedMps = ps.speedMps ?? 0;
        playerStartOnGround = false;
      }
    } else {
      playerPos = ps.pos ?? { x: 0, y: 1000, z: 0 };
      playerHeadingRad = ps.headingRad ?? 0;
      playerSpeedMps = ps.speedMps ?? 0;
      playerStartOnGround = false;
    }
    // Spawns directly via spawnAircraftOnly (not the public spawnEntity path) solely to thread
    // playerStartOnGround through — see spawnAircraftOnly's doc comment for why a runway spawn
    // must start with gear down. Player-specific bookkeeping (IsPlayer flag, playerEntityIdInternal)
    // below mirrors exactly what spawnEntity's aircraft branch would otherwise have done.
    const playerId = this.spawnAircraftOnly(0, playerPos, playerHeadingRad, playerSpeedMps, ps.aircraftId ?? PLAYER_DEFAULT_AIRCRAFT_ID, playerStartOnGround, true);
    if (playerId !== NO_ENTITY_ID) {
      const state = this.pool.get(playerId);
      if (state) {
        state.flags |= EntityFlag.IsPlayer;
        // The fuel the player chose to take (the loadout screen); drop tanks still start full.
        if (ps.fuelFrac !== undefined && Number.isFinite(ps.fuelFrac)) state.fuelKg *= Math.min(1, Math.max(0.05, ps.fuelFrac));
        this.applyTransportStart(state, ps.aircraftId ?? PLAYER_DEFAULT_AIRCRAFT_ID, ps.cargoKg, ps.failedEngines, playerStartOnGround);
        // An airdrop load rigged in the hold (its mass is cargo: the bundles' when no cargo is given).
        const dropDef = getAircraftDefinition(ps.aircraftId ?? PLAYER_DEFAULT_AIRCRAFT_ID);
        if (ps.airdrop && dropDef?.airdrop) {
          this.airdrops.load(playerId, dropDef.airdrop, ps.airdrop);
          if (state.cargoMassKg === undefined && dropDef.massModel) {
            state.cargoMassKg = Math.min(ps.airdrop.bundles * ps.airdrop.bundleKg, dropDef.massModel.maxCargoKg);
            state.cargoCgBodyX = dropDef.massModel.cargoCgBodyX;
          }
        }
      }
      this.playerEntityIdInternal = playerId;
    }

    // AI flights.
    for (const flight of mission.aiFlights) {
      let flightLeaderId: EntityId = NO_ENTITY_ID;
      for (let j = 0; j < flight.count; j++) {
        let pos: Vec3Like;
        let headingRad: number;
        let speedMps: number;
        let startOnGround: boolean;
        if (flight.startAirportId !== undefined && flight.startRunwayId !== undefined) {
          const runway = this.deps.navDb.getRunway(flight.startAirportId, flight.startRunwayId);
          if (runway) {
            headingRad = runway.headingRad;
            speedMps = flight.startSpeedMps ?? 0;
            pos = { x: runway.thresholdPos.x, y: runway.elevationM + groundSpawnClearanceM(flight.aircraftId), z: runway.thresholdPos.z };
            startOnGround = true;
          } else {
            headingRad = flight.startHeadingRad ?? 0;
            speedMps = flight.startSpeedMps ?? 0;
            pos = flight.startPos ?? { x: 0, y: 1000, z: 0 };
            startOnGround = false;
          }
        } else {
          headingRad = flight.startHeadingRad ?? 0;
          speedMps = flight.startSpeedMps ?? 0;
          pos = flight.startPos ?? { x: 0, y: 1000, z: 0 };
          startOnGround = false;
        }
        if (j > 0) {
          const right = rightWorldInto(headingRad, this.rightScratch);
          pos = { x: pos.x + right.x * 40 * j, y: pos.y, z: pos.z + right.z * 40 * j };
        }
        const entityId = this.spawnAircraftOnly(flight.team, pos, headingRad, speedMps, flight.aircraftId, startOnGround);
        if (entityId === NO_ENTITY_ID) continue;
        if (j === 0) flightLeaderId = entityId;
        if (flight.team !== 0) this.hostileAircraftIds.add(entityId);
        if (flight.remote) {
          this.addRemote(entityId, flight.aircraftId, flight.loadout);
          continue;
        }

        const formation: AiFormationSlotLike | undefined =
          flight.count > 1
            ? { role: j === 0 ? 'leader' : 'wingman', leaderId: j === 0 ? NO_ENTITY_ID : flightLeaderId, slotRightM: 150, slotBackM: 100 * j, slotUpM: -20 }
            : undefined;
        const params: AiPilotSpawnParamsLike = {
          aircraftDefId: flight.aircraftId,
          team: flight.team,
          difficulty: flight.difficulty,
          seed: subSeed(this.missionSeedInternal, 'ai:' + flight.id + ':' + j),
          homeAirportId: flight.homeAirportId,
          homeRunwayId: flight.homeRunwayId,
          patrolCenterWorld: flight.patrolCenterWorld,
          patrolRadiusM: flight.patrolRadiusM,
          formation,
          ...(flight.duel ? { duel: true } : {}),
          ...(flight.drone ? { drone: { speedMps: flight.droneSpeedMps ?? 150 } } : {}),
        };
        if (flight.drone) {
          const st = this.pool.get(entityId);
          if (st) st.flags |= EntityFlag.Drone;
        }
        const sk = flight.strike;
        const aim = sk && sk.targets.length > 0 ? sk.targets[j % sk.targets.length]! : undefined;
        if (sk && aim) {
          const target = { x: aim.x, y: this.deps.sampler.heightAt(aim.x, aim.z), z: aim.z };
          params.strike = { target, ingressAltM: sk.ingressAltM ?? 6000, ...(sk.lowLevelAglM !== undefined ? { lowLevelAglM: sk.lowLevelAglM } : {}), standoffM: sk.standoffM ?? 30000 };
          this.pendingStrikeArm.set(entityId, target);
        }
        const pilot = this.deps.createAiPilot(params);
        this.pilots.set(entityId, pilot);
        const rec = this.aircraft.get(entityId);
        if (rec) {
          rec.pilotCtx = this.buildPilotContext(entityId, rec);
          const def = getAircraftDefinition(flight.aircraftId);
          if (def && (flight.loadoutId || flight.loadout)) rec.loadout = resolveLoadout(def, flight.loadoutId, flight.loadout);
        }
      }
    }

    this.spawnGround(mission);
    this.routeIndex = (mission.route?.length ?? 0) > 0 ? 0 : -1;
    this.briefedRouteIndex = -1;
    this.gcasClearance = GCAS_NO_THREAT_M;
    this.gcasDueSec = 0;
    this.gcasHoldSec = 0;
    this.missionEndedThisLoad = false;
  }

  /** A friend duel's other jet: no AI pilot; its states come from the other player's browser. */
  private addRemote(id: EntityId, defId: string, loadout: LoadoutPreset['fit'] | undefined): void {
    const rec = this.aircraft.get(id);
    const def = getAircraftDefinition(defId);
    if (rec && def && loadout) rec.loadout = resolveLoadout(def, undefined, loadout);
    this.remote = new RemotePlayer(id, this.playerEntityIdInternal, {
      entity: (e) => this.pool.get(e),
      damage: (e) => this.pool.getDamage(e),
      ownMissiles: (each) => {
        for (const m of this.ownMissiles) {
          const st = this.pool.get(m);
          if (st) each(st);
        }
      },
      spawnMissile: (pos) => this.spawnEntity({ kind: EntityKind.Missile, team: 1, pos, headingRad: 0, shooterId: id }),
      despawn: (e) => this.despawnEntity(e),
      push: (e) => void this.eventQueue.push(e),
      creditCrash: (e) => (this.deps.combat as Partial<CombatPortWithBriefing>).creditCrash?.(e, this.simTimeSecInternal),
    });
  }

  receiveDuel(msg: unknown): void {
    if (this.remote && isDuelState(msg)) this.remote.receive(msg, this.simTimeSecInternal);
  }

  composeDuel(): object | undefined {
    const rec = this.aircraft.get(this.playerEntityIdInternal);
    return rec && this.remote?.compose(this.simTimeSecInternal, rec.inputs);
  }

  /** Airbase structures become static targets; the mission's ground groups become ground-unit entities (and targets). */
  private spawnGround(mission: Mission): void {
    this.ground = new GroundTargetSet();
    this.groundUnits.length = 0;
    // Air-defence sites: the groups whose template carries a system (a fresh object per load).
    this.airDefence = { sites: [], units: [] };
    for (const g of mission.groundGroups ?? []) {
      const system = g.template ? SITE_TEMPLATES[g.template]?.airDefence : undefined;
      if (system) this.airDefence.sites.push({ id: g.id, team: g.team, system, emcon: g.emcon ?? 'active', ...(g.holdFireShortOf ? { holdFireShortOf: g.holdFireShortOf } : {}) });
    }
    this.runways = new RunwayDamage();
    for (const a of (mission.world.airports ?? []) as readonly Partial<AirportLayout>[]) {
      addAirbaseStructures(this.ground, a);
      this.runways.addAirport(a);
    }
    for (const u of placeGroundGroups(mission.groundGroups ?? [], this.deps.sampler)) {
      const id = this.pool.allocate(EntityKind.Ground, u.team);
      if (id === NO_ENTITY_ID) break;
      const state = this.pool.get(id)!;
      state.pos.x = u.x;
      state.pos.y = u.groundY;
      state.pos.z = u.z;
      Quat.fromYawPitchRoll(u.headingRad, 0, 0, state.rot);
      state.vel.x = 0;
      state.vel.y = 0;
      state.vel.z = 0;
      state.hp = 100;
      state.stores = Math.max(0, GROUND_TYPE_IDS.indexOf(u.type.id));
      state.flags = 0;
      const tg = this.ground.add({
        entityId: id,
        targetId: `unit:${u.groupId}:${u.index}`,
        typeId: u.type.id,
        groupId: u.groupId,
        team: u.team,
        armor: u.type.armor,
        toughness: u.type.toughness,
        burnSec: u.type.burnSec,
        pos: { x: u.x, y: u.groundY + u.type.halfExtentsM.y, z: u.z },
        headingRad: u.headingRad,
        half: { ...u.type.halfExtentsM },
      });
      this.groundUnits.push({ id, key: tg.key });
      if (this.airDefence.sites.some((s) => s.id === u.groupId)) this.airDefence.units.push({ entityId: id, siteId: u.groupId, typeId: u.type.id });
    }
  }

  /**
   * The player's route: the active steerpoint moves on when passed (within ROUTE_CAPTURE_M, or abeam
   * within ROUTE_ABEAM_M for a navigation point); a target steerpoint becoming active loads its aim
   * points as the designated point.
   */
  private stepRoute(): void {
    const route = this.mission?.route;
    if (!route || this.routeIndex < 0) return;
    const p = this.pool.get(this.playerEntityIdInternal);
    if (!p || !p.alive) return;
    while (this.routeIndex < route.length) {
      const wp = route[this.routeIndex]!;
      const dx = wp.pos.x - p.pos.x, dz = wp.pos.z - p.pos.z;
      const d = Math.hypot(dx, dz);
      const behind = dx * p.vel.x + dz * p.vel.z < 0;
      if (d < ROUTE_CAPTURE_M || (!wp.target && behind && d < ROUTE_ABEAM_M)) this.routeIndex++;
      else break;
    }
    const wp = route[this.routeIndex];
    if (wp?.target && this.briefedRouteIndex !== this.routeIndex) {
      this.briefedRouteIndex = this.routeIndex;
      const pts = (wp.aimPoints && wp.aimPoints.length > 0 ? wp.aimPoints : [wp.pos]).map((a) => ({ x: a.x, y: this.deps.sampler.heightAt(a.x, a.z), z: a.z }));
      (this.deps.combat as Partial<CombatPortWithBriefing>).loadBriefedTarget?.(this.playerEntityIdInternal, pts);
    }
  }

  /** Arms AI strike aircraft once their weapon systems exist (the first combat step after spawn). */
  private armStrikes(): void {
    if (this.pendingStrikeArm.size === 0) return;
    const port = this.deps.combat as Partial<CombatPortWithBriefing>;
    for (const [id, p] of this.pendingStrikeArm) if (!port.armStrike || port.armStrike(id, p)) this.pendingStrikeArm.delete(id);
  }

  /** The route and ground-collision fields of the HUD block (SnapshotHudExt). */
  private writeHudExt(out: Float64Array, state: EntityState | undefined): void {
    const o = HUD_BLOCK_START + HUD_EXT_BASE;
    const route = this.mission?.route;
    const wp = route && this.routeIndex >= 0 ? route[this.routeIndex] : undefined;
    out[o + SnapshotHudExt.ROUTE_INDEX] = wp ? this.routeIndex : -1;
    out[o + SnapshotHudExt.ROUTE_X] = wp?.pos.x ?? 0;
    out[o + SnapshotHudExt.ROUTE_Y] = wp ? this.deps.sampler.heightAt(wp.pos.x, wp.pos.z) : 0;
    out[o + SnapshotHudExt.ROUTE_Z] = wp?.pos.z ?? 0;
    out[o + SnapshotHudExt.TOT_INDEX] = -1;
    out[o + SnapshotHudExt.TOT_DELTA_SEC] = 0;
    out[o + SnapshotHudExt.TOT_GS_MPS] = 0;
    out[o + SnapshotHudExt.GCAS_CLEARANCE_M] = this.gcasClearance;
    const combat = this.aircraft.get(this.playerEntityIdInternal)?.combat;
    out[o + SnapshotHudExt.AG_CUE] = combat?.agCue ?? 0;
    out[o + SnapshotHudExt.AG_CUE_FLAGS] = combat?.agCueFlags ?? 0;
    const flapPos = state?.flapPos;
    out[o + SnapshotHudExt.FLAP_LEVER] = flapPos !== undefined ? (state?.flapDetent ?? 0) : -1;
    out[o + SnapshotHudExt.FLAP_POS] = flapPos ?? -1;
    const ad = this.airdrops.status(this.playerEntityIdInternal, state, this.airdropStatus);
    out[o + HUD_AIRDROP_OFFSET + SnapshotHudAirdrop.LEFT] = ad.left;
    out[o + HUD_AIRDROP_OFFSET + SnapshotHudAirdrop.STATE] = !ad.loaded ? AirdropStateCode.None : ad.armed ? AirdropStateCode.Armed : AirdropStateCode.Safe;
    this.writeGroundMap(out, o);
    if (!route || !wp || !state) return;
    // Distance along the route to the next steerpoint with a planned time.
    let dist = Math.hypot(wp.pos.x - state.pos.x, wp.pos.z - state.pos.z);
    for (let k = this.routeIndex; k < route.length; k++) {
      if (k > this.routeIndex) dist += Math.hypot(route[k]!.pos.x - route[k - 1]!.pos.x, route[k]!.pos.z - route[k - 1]!.pos.z);
      const tot = route[k]!.tot;
      if (tot === undefined) continue;
      const gs = Math.hypot(state.vel.x, state.vel.z);
      out[o + SnapshotHudExt.TOT_INDEX] = k;
      out[o + SnapshotHudExt.TOT_DELTA_SEC] = gs > 30 ? this.simTimeSecInternal + dist / gs - tot : 0;
      out[o + SnapshotHudExt.TOT_GS_MPS] = tot > this.simTimeSecInternal ? dist / (tot - this.simTimeSecInternal) : 0;
      return;
    }
  }

  /** The player's ground-map radar (SnapshotHudExt.GROUND_*): the briefed aim points, then the contacts; the one at the SPI flagged. */
  private writeGroundMap(out: Float64Array, o: number): void {
    const gm = (this.deps.combat as Partial<CombatPortWithGroundMap>).groundMap?.(this.playerEntityIdInternal);
    let n = 0;
    if (gm) {
      const { map, spiValid, spi } = gm;
      const nb = map.briefed.length;
      for (let i = 0; i < nb + map.count && n < MAX_GROUND_CONTACTS; i++) {
        const briefed = i < nb;
        const p = briefed ? map.briefed[i]! : map.contacts[i - nb]!;
        const e = o + SnapshotHudExt.GROUND_BASE + n * SNAPSHOT_GROUND_STRIDE;
        out[e + SnapshotGround.X] = p.x;
        out[e + SnapshotGround.Z] = p.z;
        out[e + SnapshotGround.KIND] = briefed ? GroundMapKind.Briefed : map.contacts[i - nb]!.kind;
        const at = spiValid && Math.hypot(p.x - spi.x, p.z - spi.z) <= GROUND_MAP_MATCH_M;
        out[e + SnapshotGround.FLAGS] = (at ? SnapshotGroundFlag.Designated : 0) | (briefed ? SnapshotGroundFlag.Briefed : 0);
        n++;
      }
    }
    out[o + SnapshotHudExt.GROUND_COUNT] = n;
  }

  /** Ground-unit entities follow their targets' damage (hit points, destroyed/burning/damaged flags). */
  private syncGroundUnits(): void {
    for (let i = 0; i < this.groundUnits.length; i++) {
      const u = this.groundUnits[i]!;
      const state = this.pool.get(u.id);
      const tg = this.ground.targets[u.key];
      if (!state || !tg) continue;
      state.hp = Math.round(tg.hp * 100);
      let f = state.flags & ~(GroundFlag.Destroyed | GroundFlag.Burning | GroundFlag.Damaged);
      if (tg.state === TargetStateCode.Destroyed) f |= GroundFlag.Destroyed;
      else if (tg.state === TargetStateCode.Damaged) f |= GroundFlag.Damaged;
      if (tg.burnLeftSec > 0) f |= GroundFlag.Burning;
      state.flags = f;
    }
  }

  reset(): void {
    if (this.mission) this.loadMission(this.mission);
    else this.internalReset();
  }

  private internalReset(): void {
    this.pool = createEntityPoolInternal(this.poolCapacity);
    this.aircraft.clear();
    this.pilots.clear();
    this.eventQueue.clear();
    this.jettisoned.clear();
    this.jettisonSerial = 0;
    this.airdrops.clear();
    this.tickInternal = 0;
    this.simTimeSecInternal = 0;
    this.playerEntityIdInternal = NO_ENTITY_ID;
    this.hostileAircraftIds.clear();
    this.remote = undefined;
    this.ownMissiles.clear();
    this.pendingStrikeArm.clear();
    this.missionEndedThisLoad = false;
    this.service.state = ServiceStateCode.None;
    this.service.active = false;
    this.service.prevHeld = false;
    this.service.fuelFrac = 0;
    this.service.armFrac = 0;
  }

  // ---- spawning ----

  /**
   * Allocates an aircraft entity + its World-owned bookkeeping records, WITHOUT attaching a Pilot.
   * Shared by spawnEntity (manual path) and loadMission's AI-flight loop (formation-aware path).
   *
   * `startOnGround` must be true for any spawn placed via a runway lookup (position is
   * `runway.elevationM + RUNWAY_SPAWN_CLEARANCE_M`, i.e. resting height, not airborne
   * clearance — see that constant's own doc comment for the exact derivation): gearPos
   * otherwise starts at the pool's zeroed default (fully retracted) and takes
   * GEAR_TRAVEL_RATE_PER_SEC's full ~2s to extend past GEAR_CONTACT_GEARPOS_THRESHOLD
   * (landingGear.ts), so a "parked on the runway" spawn would free-fall for two seconds before
   * any gear contact force could ever apply — producing an uncontrolled tumble (large computed AoA from
   * the resulting fall velocity) before the player or AI ever gets a tick of authority. Airborne
   * spawns (AI flights via startPos/startSpeedMps, or the player's non-runway pos fallback)
   * correctly want gear retracted at spawn, so they must NOT set this.
   */
  private spawnAircraftOnly(team: 0 | 1, pos: Vec3Like, headingRad: number, speedMps: number, aircraftDefId: string, startOnGround: boolean, withDropTanks = false): EntityId {
    if (!this.deps.flightModel.hasDefinition(aircraftDefId)) return NO_ENTITY_ID;
    const id = this.pool.allocate(EntityKind.Aircraft, team);
    if (id === NO_ENTITY_ID) return NO_ENTITY_ID;
    const state = this.pool.get(id);
    if (!state) return NO_ENTITY_ID;
    // src/physics/fcs.ts keeps its trim-integral/last-gLoad state in a
    // module-private, pool-index-keyed table (not part of EntityState/
    // DamageState — see 02-flight-model.md section 4.9/9) precisely so a
    // freshly (re)spawned aircraft never inherits a stale value left behind
    // by whichever previous occupant used this same pool slot — including,
    // critically, a previous occupant from a DIFFERENT World instance in the
    // same process (fcs.ts's arrays are module-level, not per-World). This
    // call was previously missing, which made a fresh World's physics
    // depend on unrelated earlier World instances' history in the same
    // process — a real, reproducible determinism bug (two fresh
    // SimWorldHandles built from the same seed/inputs diverging).
    resetFcsTrimState(unpackEntityId(id).index);
    state.pos.x = pos.x;
    state.pos.y = pos.y;
    state.pos.z = pos.z;
    Quat.fromYawPitchRoll(headingRad, 0, 0, state.rot);
    const fwd = forwardWorldInto(headingRad, this.fwdScratch);
    state.vel.x = fwd.x * speedMps;
    state.vel.y = fwd.y * speedMps;
    state.vel.z = fwd.z * speedMps;
    state.fuelKg = this.deps.flightModel.maxFuelKg(aircraftDefId);
    // Full drop tanks for the player only (the AI has no jettison logic, so it flies clean);
    // J / the jettisonTanks input drops them (src/physics).
    const tanks = withDropTanks ? this.playerTanks(aircraftDefId) : undefined;
    state.dropTankCount = tanks ? tanks.count : 0;
    state.dropTankFuelKg = tanks ? tanks.fuelKg : 0;
    state.dropTankShellKg = tanks ? tanks.shellKg : 0;
    state.dropTankDragAreaM2 = tanks ? tanks.dragAreaM2 : 0;
    // gearPos starts at the pool's zeroed default (fully retracted) EXCEPT
    // for a ground start (see this method's doc comment), where it must be
    // set to fully-down immediately so the very first physics tick already
    // finds ground contact at the spawn height instead of free-falling
    // through it while gear spends ~2s animating up from 0.
    // EntityFlag.GearDownCommanded is left at the pool's zeroed default in
    // both cases — PilotInputs.gearDown defaults to true (see
    // defaultPilotInputs()) and it is the flight model's own job
    // (FlightModelPort.step) to derive that flag from the input every tick,
    // not World's; it self-corrects on the first tick regardless.
    state.gearPos = startOnGround ? 1 : 0;

    const rec: AircraftRecord = {
      aircraftDefId,
      inputs: defaultPilotInputs(),
      telemetry: zeroTelemetry(),
      combat: defaultCombatStatus(),
      env: zeroEnvironment(),
      atmosphereScratch: { airDensityKgM3: 1.225, soundSpeedMps: 340.29 },
      activeWarningBits: 0,
      wasOnGround: false,
      wasStructureAlive: true,
      pilotCtx: undefined,
    };
    this.aircraft.set(id, rec);
    // Which 3D model draws it (the renderer reads it off the flags).
    const model = this.deps.flightModel.renderModel?.(aircraftDefId) ?? 0;
    state.flags = (state.flags & ~AIRCRAFT_MODEL_MASK) | ((model << AIRCRAFT_MODEL_SHIFT) & AIRCRAFT_MODEL_MASK);
    return id;
  }

  /**
   * Transport start state (AircraftDefinition.engines/highLift/massModel aircraft only; nothing for
   * the fighters): flaps up, the cargo the mission loads (held to massModel.maxCargoKg) and any
   * engines the mission starts failed. Engines start at idle on the ground and at the lever's N1
   * in the air (the flight model creates them that way when absent).
   */
  private applyTransportStart(state: EntityState, defId: string, cargoKg: number | undefined, failedEngines: readonly number[] | undefined, onGround: boolean): void {
    const def = getAircraftDefinition(defId);
    if (!def) return;
    if (def.highLift) {
      state.flapDetent = 0;
      state.flapPos = 0;
      state.slatPos = 0;
      state.spoilerPos = 0;
    }
    if (def.massModel && cargoKg !== undefined && Number.isFinite(cargoKg) && cargoKg > 0) {
      state.cargoMassKg = Math.min(cargoKg, def.massModel.maxCargoKg);
      state.cargoCgBodyX = def.massModel.cargoCgBodyX;
    }
    if (def.engines) {
      state.engines = createEngineStates(def, onGround ? undefined : n1ForLever(def, state.throttle));
      for (const i of failedEngines ?? []) {
        const e = state.engines[i];
        if (e) {
          e.failed = true;
          e.n1 = 0;
        }
      }
    }
  }

  private buildPilotContext(id: EntityId, rec: AircraftRecord): PilotContext {
    const state = this.pool.get(id) as EntityState;
    const damage = this.pool.getDamage(id) as DamageState;
    const self = this;
    return {
      self: state,
      selfDamage: damage,
      telemetry: rec.telemetry,
      get contacts() {
        // Populated by CombatPort.step (combatAdapter.ts) via updateSensors,
        // exposed back to World through the CombatPortWithContacts surface
        // (combatContext.ts) — see 10-core-worker.md section 4.1 step 2 and
        // section 9 item 6. Falls back to EMPTY_CONTACTS for any combat.step
        // fake/stub that only implements the pinned CombatPort interface
        // (e.g. this module's own unit tests).
        const combat = self.deps.combat as Partial<CombatPortWithContacts>;
        return combat.getContacts ? combat.getContacts(id) : EMPTY_CONTACTS;
      },
      combat: rec.combat,
      sampler: self.deps.sampler,
      navDb: self.deps.navDb,
      windWorldMps: self.windWorldMpsScratch,
      get simTimeSec() {
        return self.simTimeSecInternal;
      },
    };
  }

  spawnEntity(spec: SpawnSpec): EntityId {
    if (spec.kind === EntityKind.Aircraft) {
      if (!spec.aircraftDefId) return NO_ENTITY_ID;
      const speedMps = spec.speedMps ?? 0;
      // Manual spawn path (no runway lookup available in SpawnSpec) — always airborne-default
      // (gear retracted), matching every current caller (debug/editor spawn commands).
      const id = this.spawnAircraftOnly(spec.team, spec.pos, spec.headingRad, speedMps, spec.aircraftDefId, false);
      if (id === NO_ENTITY_ID) return NO_ENTITY_ID;
      const rec = this.aircraft.get(id);
      if (spec.difficulty && rec) {
        const params: AiPilotSpawnParamsLike = {
          aircraftDefId: spec.aircraftDefId,
          team: spec.team,
          difficulty: spec.difficulty,
          seed: subSeed(this.missionSeedInternal, 'ai:manual:' + id),
        };
        const pilot = this.deps.createAiPilot(params);
        this.pilots.set(id, pilot);
        rec.pilotCtx = this.buildPilotContext(id, rec);
      }
      return id;
    }

    const id = this.pool.allocate(spec.kind, spec.team);
    if (id === NO_ENTITY_ID) return NO_ENTITY_ID;
    const state = this.pool.get(id);
    if (!state) return NO_ENTITY_ID;
    state.pos.x = spec.pos.x;
    state.pos.y = spec.pos.y;
    state.pos.z = spec.pos.z;
    Quat.fromYawPitchRoll(spec.headingRad, 0, 0, state.rot);
    const speedMps = spec.speedMps ?? 0;
    const fwd = forwardWorldInto(spec.headingRad, this.fwdScratch);
    state.vel.x = fwd.x * speedMps;
    state.vel.y = fwd.y * speedMps;
    state.vel.z = fwd.z * speedMps;
    if (this.remote && spec.kind === EntityKind.Missile && spec.shooterId === this.playerEntityIdInternal) this.ownMissiles.add(id);
    return id;
  }

  despawnEntity(id: EntityId): void {
    this.ownMissiles.delete(id);
    this.pool.release(id);
    this.pilots.delete(id);
    this.aircraft.delete(id);
  }

  // ---- input / difficulty / pause ----

  setPlayerInput(entityId: EntityId, inputs: PilotInputs): void {
    const rec = this.aircraft.get(entityId);
    if (!rec) return;
    const target = rec.inputs;
    target.pitch = inputs.pitch;
    target.roll = inputs.roll;
    target.yaw = inputs.yaw;
    target.throttle = inputs.throttle;
    target.afterburner = inputs.afterburner;
    target.brakes = inputs.brakes;
    target.gearDown = inputs.gearDown;
    target.airbrake = inputs.airbrake;
    target.trigger = inputs.trigger;
    target.launch = inputs.launch;
    target.cycleWeapon = inputs.cycleWeapon;
    target.cycleTarget = inputs.cycleTarget;
    target.nwsEnabled = inputs.nwsEnabled ?? false;
    // Optional fields must be copied too: this field-by-field copy silently dropped both, so the
    // Settings "AoA limiter" toggle never reached the sim and drop tanks could not be jettisoned.
    target.alphaLimiterDisabled = inputs.alphaLimiterDisabled ?? false;
    target.pitchRateScale = inputs.pitchRateScale ?? 1;
    target.rollRateScale = inputs.rollRateScale ?? 1;
    target.yawRateScale = inputs.yawRateScale ?? 1;
    target.jettisonTanks = inputs.jettisonTanks ?? false;
    target.lights = inputs.lights ?? 0;
    target.requestService = inputs.requestService ?? false;
    target.radarModeCycle = inputs.radarModeCycle ?? false;
    target.dispenseFlare = inputs.dispenseFlare ?? false;
    target.dispenseChaff = inputs.dispenseChaff ?? false;
    target.podSlewX = inputs.podSlewX ?? 0;
    target.podSlewY = inputs.podSlewY ?? 0;
    target.podZoom = inputs.podZoom ?? false;
    target.podTrack = inputs.podTrack ?? false;
    target.laser = inputs.laser ?? false;
    target.throttleActive = inputs.throttleActive ?? false;
    // Transport controls (read only by aircraft with flaps / reversers / a ramp).
    target.flapLever = inputs.flapLever ?? 0;
    target.reverseThrust = inputs.reverseThrust ?? false;
    target.rampOpen = inputs.rampOpen ?? false;
    target.fuelDump = inputs.fuelDump ?? false;
    target.airdropRelease = inputs.airdropRelease ?? false;
  }

  commandAutopilot(action: AutopilotAction): void {
    const rec = this.aircraft.get(this.playerEntityIdInternal);
    if (!rec) return;
    applyAutopilotAction(this.ap, action, rec.telemetry, rec.inputs.throttle);
  }

  setDifficulty(entityId: EntityId, difficulty: AiDifficulty): void {
    const rec = this.aircraft.get(entityId);
    if (!rec || !this.pilots.has(entityId)) return;
    const params: AiPilotSpawnParamsLike = {
      aircraftDefId: rec.aircraftDefId,
      team: (this.pool.get(entityId)?.team ?? 0) as 0 | 1,
      difficulty,
      seed: subSeed(this.missionSeedInternal, 'ai:redifficulty:' + entityId),
    };
    const pilot = this.deps.createAiPilot(params);
    this.pilots.set(entityId, pilot);
  }

  setPaused(paused: boolean): void {
    this.pausedInternal = paused;
  }

  // ---- getters ----

  getPlayerEntityId(): EntityId {
    return this.playerEntityIdInternal;
  }
  getEntityState(id: EntityId): EntityState | undefined {
    return this.pool.get(id);
  }
  getDamageState(id: EntityId): DamageState | undefined {
    return this.pool.getDamage(id);
  }
  getTelemetry(id: EntityId): AircraftTelemetry | undefined {
    return this.aircraft.get(id)?.telemetry;
  }
  getCombatStatus(id: EntityId): CombatStatus | undefined {
    return this.aircraft.get(id)?.combat;
  }

  // ---- the per-tick step ----

  stepOnce(): void {
    if (this.pausedInternal) return;

    // Step 3 precursor: wind is computed once per tick (shared by every aircraft's env).
    stepWind(this.windState, this.currentWeather(), this.windWorldMpsScratch);

    // A friend duel's other jet: where its pilot's browser says.
    if (this.remote) {
      const own = this.aircraft.get(this.playerEntityIdInternal);
      if (own) this.remote.watchKeys(own.inputs);
      const rec = this.aircraft.get(this.remote.id);
      const st = this.pool.get(this.remote.id);
      if (rec && st) {
        this.remote.step(this.simTimeSecInternal, rec.inputs);
        rec.telemetry.altAglM = st.pos.y - this.deps.sampler.heightAt(st.pos.x, st.pos.z);
      }
    }

    // Steps 2-3: pilots (AI) then flight model, per live aircraft.
    const aircraftCount = this.pool.aircraftLiveCount();
    for (let i = 0; i < aircraftCount; i++) {
      const state = this.pool.aircraftLiveAt(i);
      if (state.id === this.remote?.id) continue;
      const rec = this.aircraft.get(state.id);
      if (!rec) continue;
      if (!state.alive) continue;

      // Step 2: AI pilot decides this tick's inputs from LAST tick's telemetry.
      const pilot = this.pilots.get(state.id);
      if (pilot && rec.pilotCtx) {
        pilot.update(rec.pilotCtx, SIM_DT_SEC_LOCAL, rec.inputs);
      }

      // Step 3: flight model.
      const damage = this.pool.getDamage(state.id);
      if (!damage) continue;
      const isaDevK = this.mission?.weather.isaDeviationK ?? 0;
      isaAtmosphereInto(state.pos.y, rec.atmosphereScratch, isaDevK);
      if (isaDevK !== 0) rec.env.isaDeviationK = isaDevK;
      rec.env.airDensityKgM3 = rec.atmosphereScratch.airDensityKgM3;
      rec.env.soundSpeedMps = rec.atmosphereScratch.soundSpeedMps;
      rec.env.windWorldMps.x = this.windWorldMpsScratch.x;
      rec.env.windWorldMps.y = this.windWorldMpsScratch.y;
      rec.env.windWorldMps.z = this.windWorldMpsScratch.z;
      rec.env.gravityMps2 = GRAVITY_MPS2;
      rec.env.groundElevationM = this.deps.sampler.heightAt(state.pos.x, state.pos.z);
      this.deps.sampler.normalAt(state.pos.x, state.pos.z, rec.env.groundNormalWorld);

      // The player's autopilot flies with a copy of the pilot's inputs (theirs stay untouched, so a
      // stick input can be seen and disconnect it).
      let inputs = rec.inputs;
      if (state.id === this.playerEntityIdInternal && !pilot) {
        Object.assign(this.apInputs, rec.inputs);
        const lim = getAircraftDefinition(rec.aircraftDefId)?.fcsLimits;
        if (stepAutopilot(this.ap, rec.telemetry, rec.inputs, lim?.maxRollRateRadS ?? 5.236, lim?.maxGLoadPos ?? 8, lim?.maxGLoadNeg ?? -3, SIM_DT_SEC_LOCAL, this.apInputs)) {
          inputs = this.apInputs;
        }
      }
      // Fuel jettison (transports): overboard at the system's rate down to its floor while the switch is on.
      const dump = getAircraftDefinition(rec.aircraftDefId)?.fuelDump;
      if (dump && rec.inputs.fuelDump && state.fuelKg > dump.minFuelKg) {
        state.fuelKg = Math.max(dump.minFuelKg, state.fuelKg - dump.rateKgS * SIM_DT_SEC_LOCAL);
        state.flags |= EntityFlag.FuelDump;
      } else if (state.flags & EntityFlag.FuelDump) {
        state.flags &= ~EntityFlag.FuelDump;
      }
      const tanksBefore = state.dropTankCount ?? 0;
      const tankFuelBefore = state.dropTankFuelKg ?? 0;
      this.deps.flightModel.step(rec.aircraftDefId, state, damage, inputs, rec.env, SIM_DT_SEC_LOCAL, state);
      this.deps.flightModel.computeTelemetry(rec.aircraftDefId, state, damage, rec.env, rec.telemetry);
      if (tanksBefore > 0 && (state.dropTankCount ?? 0) === 0) this.releaseTanks(state, rec.aircraftDefId, tankFuelBefore);
    }

    // Step 3b: jettisoned stores fall (after the aircraft, so a store released this tick starts where its pylon is now).
    this.jettisonEnv.windWorldMps = this.windWorldMpsScratch;
    this.jettisoned.step(SIM_DT_SEC_LOCAL, this.pool, this.deps.sampler, this.jettisonEnv, this.eventQueue);

    // Step 3c: airdrop: the player's release button (or the weapon release) with the ramp open drops
    // a stick; the bundles leave the ramp in turn and fall under their canopies.
    const ade = this.airdropEnv;
    ade.windWorldMps = this.windWorldMpsScratch;
    ade.gustMps = this.mission?.weather.gustMps ?? 0;
    ade.simTimeSec = this.simTimeSecInternal;
    ade.seed = this.airdropSeed;
    const pdrop = this.aircraft.get(this.playerEntityIdInternal);
    const pstate = this.pool.get(this.playerEntityIdInternal);
    if (pdrop && pstate) {
      const t = pdrop.telemetry;
      this.airdrops.input(pstate.id, !!pdrop.inputs.airdropRelease || pdrop.inputs.launch, pstate, t.iasMps, t.altAglM, ade, this.eventQueue, this.pool);
    }
    this.airdrops.step(SIM_DT_SEC_LOCAL, this.pool, this.deps.sampler, ade, this.eventQueue);

    // Step 4: warning-bit evaluation.
    for (let i = 0; i < aircraftCount; i++) {
      const state = this.pool.aircraftLiveAt(i);
      const rec = this.aircraft.get(state.id);
      if (!rec || !state.alive || state.id === this.remote?.id) continue;
      const t = rec.telemetry;
      let bits = 0;
      // No stall warning parked or taxiing: at a standstill the angle of attack is meaningless.
      if (t.stalled && !(state.flags & EntityFlag.OnGround) && t.iasMps > 25) bits |= WarningBit.Stall;
      if (t.fuelFrac < WARNING_LOW_FUEL_FRAC) bits |= WarningBit.LowFuel;
      if (t.gLoad > WARNING_OVER_G_POS || t.gLoad < WARNING_OVER_G_NEG) bits |= WarningBit.OverG;
      if (t.iasMps > WARNING_OVERSPEED_IAS_MPS || t.mach > WARNING_OVERSPEED_MACH) bits |= WarningBit.Overspeed;
      // Ground proximity. The player: a predicted recovery over the terrain ahead (src/core/gcas.ts),
      // except configured to land (gear down, slow), where only a steep sink close to the ground warns.
      const landing = (state.flags & EntityFlag.GearDownCommanded) !== 0 && t.iasMps < 110;
      if (state.id === this.playerEntityIdInternal && !landing) {
        this.gcasDueSec -= SIM_DT_SEC_LOCAL;
        if (this.gcasDueSec <= 0) {
          this.gcasDueSec = 0.1;
          this.gcasClearance = t.onGround ? GCAS_NO_THREAT_M : gcasClearanceM(state.pos, state.vel, t.rollRad, this.deps.sampler);
        }
        this.gcasHoldSec = this.gcasClearance < GCAS_WARN_CLEARANCE_M ? 1 : this.gcasHoldSec - SIM_DT_SEC_LOCAL;
        if (this.gcasHoldSec > 0) bits |= WarningBit.TerrainPullUp;
      } else {
        if (state.id === this.playerEntityIdInternal) this.gcasClearance = GCAS_NO_THREAT_M;
        if (t.altAglM < WARNING_TERRAIN_PULLUP_AGL_M && t.vspeedMps < -WARNING_TERRAIN_PULLUP_SINK_MPS) bits |= WarningBit.TerrainPullUp;
      }
      if (
        t.altAglM < WARNING_GEAR_UNSAFE_AGL_M &&
        t.vspeedMps < -WARNING_GEAR_UNSAFE_SINK_MPS &&
        t.iasMps < WARNING_GEAR_UNSAFE_MAX_IAS_MPS &&
        state.gearPos < 0.99 &&
        !(state.flags & EntityFlag.GearDownCommanded)
      ) {
        bits |= WarningBit.GearUnsafe;
      }
      // A missile coming at the aircraft (the RWR's / a transport's MAWS's missile-inbound call; the
      // combat step sets it and emits its own warning edges).
      if (rec.combat.missileInboundWarning) bits |= WarningBit.MissileLaunch;
      const prevBits = rec.activeWarningBits;
      if (bits !== prevBits) {
        this.pushWarningEdge(state.id, prevBits, bits, WarningBit.Stall);
        this.pushWarningEdge(state.id, prevBits, bits, WarningBit.LowFuel);
        this.pushWarningEdge(state.id, prevBits, bits, WarningBit.OverG);
        this.pushWarningEdge(state.id, prevBits, bits, WarningBit.Overspeed);
        this.pushWarningEdge(state.id, prevBits, bits, WarningBit.TerrainPullUp);
        this.pushWarningEdge(state.id, prevBits, bits, WarningBit.GearUnsafe);
      }
      rec.activeWarningBits = bits;
    }

    // Step 5: touchdown/crash detection.
    for (let i = 0; i < aircraftCount; i++) {
      const state = this.pool.aircraftLiveAt(i);
      const rec = this.aircraft.get(state.id);
      if (!rec || !state.alive || state.id === this.remote?.id) continue;
      const onGroundNow = (state.flags & EntityFlag.OnGround) !== 0;
      if (!rec.wasOnGround && onGroundNow) {
        this.eventQueue.push({
          type: 'touchdown',
          entityId: state.id,
          vspeedMps: Math.abs(rec.telemetry.vspeedMps),
          pos: { x: state.pos.x, y: state.pos.y, z: state.pos.z },
        });
      }
      rec.wasOnGround = onGroundNow;

      const damage = this.pool.getDamage(state.id);
      if (damage) {
        // Terrain-impact fallback (see TERRAIN_IMPACT_PENETRATION_M's doc comment in
        // contracts/sim.ts for why this exists): ground contact is otherwise only checked at
        // the 3 gear legs, which go inert whenever gear is retracted, so without this an
        // aircraft can fly straight through solid ground with no consequence at all. Forcing
        // structurePct to 0 here reuses the existing crossing-detection immediately below
        // (crash event + alive=false), which is what actually halts the aircraft: a dead
        // entity's flight-model step is skipped from the next tick on, freezing pos/vel in
        // place instead of letting it keep falling.
        if (damage.structurePct > 0 && rec.telemetry.altAglM < TERRAIN_IMPACT_PENETRATION_M) {
          damage.structurePct = 0;
        }
        // The airframe itself touching the ground (belly, nose, tail, a wing tip...) is a crash:
        // only the wheels may carry the aircraft. Before this, nothing stopped a gear-up or
        // banked-over jet sinking metres into the ground (the fallback above only fires at
        // TERRAIN_IMPACT_PENETRATION_M below the centre of gravity).
        if (damage.structurePct > 0 && this.airframeTouchesGround(state, rec.aircraftDefId, rec.telemetry.altAglM)) {
          damage.structurePct = 0;
        }
        // Water is a surface to the sampler (so gear, AI and radar all see it) but never a
        // runway: any contact with it, gear or not, is a crash.
        if (damage.structurePct > 0 && onGroundNow && this.deps.sampler.isWaterAt?.(state.pos.x, state.pos.z)) {
          damage.structurePct = 0;
        }
        // Rolling into a runway crater at speed wrecks the jet.
        if (damage.structurePct > 0 && onGroundNow && Math.hypot(state.vel.x, state.vel.z) > 10 && this.runways.inCrater(state.pos.x, state.pos.z)) {
          damage.structurePct = 0;
        }
        const isStructureAliveNow = damage.structurePct > 0;
        if (rec.wasStructureAlive && !isStructureAliveNow) {
          this.eventQueue.push({ type: 'crash', entityId: state.id, pos: { x: state.pos.x, y: state.pos.y, z: state.pos.z } });
          // Crippled by a hit and down since: the shooter's kill.
          const shooter = (this.deps.combat as Partial<CombatPortWithBriefing>).creditCrash?.(state.id, this.simTimeSecInternal);
          if (shooter !== undefined) this.eventQueue.push({ type: 'kill', targetId: state.id, sourceId: shooter });
          state.alive = false;
          state.hp = 0;
        }
        rec.wasStructureAlive = isStructureAliveNow;
      }
    }

    // Step 6: weapons/missiles/collisions/damage.
    this.deps.combat.step(SIM_DT_SEC_LOCAL, this.combatCtx, this.eventQueue);
    this.ground.step(SIM_DT_SEC_LOCAL);
    this.syncGroundUnits();
    this.stepRoute();
    this.armStrikes();

    // Step 7: ground service (refuel + re-arm) of the player.
    this.stepService(SIM_DT_SEC_LOCAL);

    // Step 8: bookkeeping.
    this.tickInternal += 1;
    this.simTimeSecInternal = this.tickInternal * SIM_DT_SEC_LOCAL;

    // Step 9: mission objective evaluation.
    if (!this.missionEndedThisLoad && this.mission) {
      const result = this.evaluateObjectives(this.mission);
      if (result) {
        this.eventQueue.push({
          type: 'missionEnded',
          outcome: result.outcome,
          objectivesCompleted: result.objectivesCompleted,
          objectivesTotal: this.mission.objectives.length,
        });
        this.missionEndedThisLoad = true;
      }
    }
  }

  /** Whether any of the aircraft's airframe hard points (AircraftDefinition.airframeContactPointsBodyM) is at or below the ground. */
  private airframeTouchesGround(state: EntityState, aircraftDefId: string, altAglM: number): boolean {
    const points = getAircraftDefinition(aircraftDefId)?.airframeContactPointsBodyM;
    // No point is further than ~6.5 m from the reference point: skip the terrain samples when clear.
    if (!points || altAglM > AIRFRAME_CONTACT_CHECK_AGL_M) return false;
    const p = this.contactScratch;
    for (const b of points) {
      Quat.rotate(state.rot, b, p);
      const x = state.pos.x + p.x;
      const z = state.pos.z + p.z;
      if (state.pos.y + p.y <= this.deps.sampler.heightAt(x, z)) return true;
    }
    return false;
  }
  private readonly contactScratch: Vec3Like = { x: 0, y: 0, z: 0 };

  /**
   * Refuel and re-arm the player while stopped (on its wheels, < 1 m/s, throttle idle) on a stand or
   * apron of a friendly or neutral base. The service key starts it; drop tanks are refitted, fuel
   * flows (internal first, then the tanks; empty to full in REFUEL_FULL_SEC) and the weapon
   * stations refill over REARM_SEC. Moving or opening the throttle stops it; what is loaded stays.
   */
  private stepService(dt: number): void {
    const sv = this.service;
    const id = this.playerEntityIdInternal;
    const state = id !== NO_ENTITY_ID ? this.pool.get(id) : undefined;
    const rec = state ? this.aircraft.get(id) : undefined;
    if (!state || !rec || !state.alive) {
      sv.state = ServiceStateCode.None;
      sv.active = false;
      return;
    }
    const held = rec.inputs.requestService ?? false;
    const pressed = held && !sv.prevHeld;
    sv.prevHeld = held;
    const speed = Math.hypot(state.vel.x, state.vel.y, state.vel.z);
    const stopped = (state.flags & EntityFlag.OnGround) !== 0 && speed < 1 && rec.inputs.throttle <= 0.05 && !rec.inputs.afterburner;
    if (!stopped || !this.inServiceZone(state.pos.x, state.pos.z)) {
      sv.state = ServiceStateCode.None;
      sv.active = false;
      return;
    }
    const maxInternal = this.deps.flightModel.maxFuelKg(rec.aircraftDefId);
    const tanks = this.playerTanks(rec.aircraftDefId);
    const full = maxInternal + tanks.fuelKg;
    const tankFuel = (state.dropTankCount ?? 0) > 0 ? (state.dropTankFuelKg ?? 0) : 0;
    const port = this.deps.combat as Partial<CombatPortWithRearm>;
    if (sv.active) {
      if ((state.dropTankCount ?? 0) < tanks.count) {
        state.dropTankCount = tanks.count;
        state.dropTankFuelKg = tankFuel;
        state.dropTankShellKg = tanks.shellKg;
        state.dropTankDragAreaM2 = tanks.dragAreaM2;
      }
      let add = (full / REFUEL_FULL_SEC) * dt;
      const toInternal = Math.min(add, Math.max(0, maxInternal - state.fuelKg));
      state.fuelKg += toInternal;
      add -= toInternal;
      if (add > 0 && tanks.count > 0) state.dropTankFuelKg = Math.min(tanks.fuelKg, (state.dropTankFuelKg ?? 0) + add);
      sv.armFrac = Math.min(1, sv.armFrac + dt / REARM_SEC);
      port.rearm?.(id, sv.armFrac);
      const now = state.fuelKg + (tanks.count > 0 ? (state.dropTankFuelKg ?? 0) : 0);
      sv.fuelFrac = full > 0 ? now / full : 1;
      if (now >= full - 0.5 && sv.armFrac >= 1) {
        sv.active = false;
        sv.state = ServiceStateCode.Complete;
      } else {
        sv.state = ServiceStateCode.Servicing;
      }
      return;
    }
    sv.fuelFrac = full > 0 ? (state.fuelKg + tankFuel) / full : 1;
    const armed = port.armedFrac ? port.armedFrac(id) : 1;
    const needs = sv.fuelFrac < 0.995 || armed < 1 || (state.dropTankCount ?? 0) < tanks.count;
    if (pressed && needs) {
      sv.active = true;
      sv.armFrac = armed;
      sv.state = ServiceStateCode.Servicing;
    } else if (sv.state !== ServiceStateCode.Complete) {
      sv.state = needs ? ServiceStateCode.Available : ServiceStateCode.None;
    }
  }

  private inServiceZone(x: number, z: number): boolean {
    const r2 = SERVICE_SPOT_RADIUS_M * SERVICE_SPOT_RADIUS_M;
    for (const s of this.serviceZones.spots) {
      const dx = s.x - x;
      const dz = s.z - z;
      if (dx * dx + dz * dz < r2) return true;
    }
    for (const poly of this.serviceZones.aprons) {
      let inside = false;
      for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
        const a = poly[i]!;
        const b = poly[j]!;
        if (a.z > z !== b.z > z && x < ((b.x - a.x) * (z - a.z)) / (b.z - a.z) + a.x) inside = !inside;
      }
      if (inside) return true;
    }
    return false;
  }

  private pushWarningEdge(entityId: EntityId, prevBits: number, bits: number, bit: number): void {
    const wasActive = (prevBits & bit) !== 0;
    const isActive = (bits & bit) !== 0;
    if (wasActive !== isActive) {
      this.eventQueue.push({ type: 'warning', entityId, bit, active: isActive });
    }
  }

  private currentWeather() {
    return (
      this.mission?.weather ?? {
        windWorldMps: { x: 0, y: 0, z: 0 },
        gustMps: 0,
        turbulence: 0,
      }
    );
  }

  // ---- mission objective evaluation (10-core-worker.md section 4.1b) ----

  private evaluateObjectives(mission: Mission): { outcome: MissionOutcome; objectivesCompleted: string[] } | undefined {
    const playerState = this.getEntityState(this.playerEntityIdInternal);
    const completed = this.completedObjectivesScratch;
    completed.length = 0;
    if (!playerState || !playerState.alive) {
      // Mission-ending outcome: a small, rare (at most once per mission,
      // never once-per-tick) copy is fine here — see 00-architecture.md's
      // own carve-out for SimEvent payload allocation — and avoids aliasing
      // a `[]`/scratch array that could later be mutated by a subsequent
      // loadMission/reset on this same World into an event a caller retained.
      return { outcome: MissionOutcome.Failure, objectivesCompleted: [] };
    }

    // Protect objectives fail the mission as soon as too much of the group (or the base's structures) is lost.
    for (const obj of mission.objectives) {
      if (obj.kind !== GroundObjectiveKind.ProtectGroup && obj.kind !== GroundObjectiveKind.ProtectStructures) continue;
      const prefix = `${String(obj.params.airportId)}:`;
      const c =
        obj.kind === GroundObjectiveKind.ProtectGroup
          ? this.ground.count((t) => t.groupId === obj.params.group && t.entityId >= 0)
          : this.ground.count((t) => t.entityId < 0 && t.targetId.startsWith(prefix) && (obj.params.group === undefined || t.groupId === obj.params.group));
      const keep = typeof obj.params.fraction === 'number' ? obj.params.fraction : 0.5;
      if (c.total > 0 && (c.total - c.destroyed) / c.total < keep) return { outcome: MissionOutcome.Failure, objectivesCompleted: [] };
    }
    for (const obj of mission.objectives) {
      if (this.isObjectiveComplete(obj, playerState)) completed.push(obj.id);
    }
    if (completed.length === mission.objectives.length && mission.objectives.length > 0) {
      return { outcome: MissionOutcome.Success, objectivesCompleted: completed.slice() };
    }
    return undefined;
  }

  private isObjectiveComplete(obj: MissionObjective, playerState: EntityState): boolean {
    switch (obj.kind) {
      case MissionObjectiveKind.DestroyAllHostiles: {
        for (const hostileId of this.hostileAircraftIds) {
          const s = this.pool.get(hostileId);
          if (s && s.alive) return false;
        }
        return true;
      }
      case MissionObjectiveKind.Land: {
        const airportId = obj.params.airportId;
        const runwayId = obj.params.runwayId;
        if (typeof airportId !== 'string' || typeof runwayId !== 'string') return false;
        const playerTelemetry = this.getTelemetry(this.playerEntityIdInternal);
        if (!playerTelemetry) return false;
        if (!(playerState.flags & EntityFlag.OnGround)) return false;
        if (playerTelemetry.iasMps >= 5) return false;
        return this.playerIsNearRunway(airportId, runwayId, playerState);
      }
      case MissionObjectiveKind.ReachWaypoint: {
        const wx = obj.params.waypointX;
        const wy = obj.params.waypointY;
        const wz = obj.params.waypointZ;
        if (typeof wx !== 'number' || typeof wy !== 'number' || typeof wz !== 'number') return false;
        const radiusM = typeof obj.params.radiusM === 'number' ? obj.params.radiusM : 200;
        const dx = playerState.pos.x - wx;
        const dy = playerState.pos.y - wy;
        const dz = playerState.pos.z - wz;
        return Math.sqrt(dx * dx + dy * dy + dz * dz) <= radiusM;
      }
      case GroundObjectiveKind.DestroyGroup: {
        const types = typeof obj.params.types === 'string' ? obj.params.types.split(',') : undefined;
        const c = this.ground.count((t) => t.groupId === obj.params.group && t.entityId >= 0 && (!types || types.includes(t.typeId)));
        const need = typeof obj.params.fraction === 'number' ? obj.params.fraction : 1;
        return c.total > 0 && c.destroyed >= Math.ceil(c.total * need - 1e-9);
      }
      case GroundObjectiveKind.DestroyStructures: {
        const prefix = `${String(obj.params.airportId)}:`;
        const group = obj.params.group;
        const c = this.ground.count((t) => t.entityId < 0 && t.targetId.startsWith(prefix) && (group === undefined || t.groupId === group));
        const need = typeof obj.params.fraction === 'number' ? obj.params.fraction : 1;
        return c.total > 0 && c.destroyed >= Math.ceil(c.total * need - 1e-9);
      }
      case GroundObjectiveKind.ProtectGroup:
      case GroundObjectiveKind.ProtectStructures:
        // Complete while held (failure is checked separately): it lets a strike end with success.
        return true;
      case GroundObjectiveKind.CloseRunway:
        return this.runways.isClosed(String(obj.params.airportId), typeof obj.params.runwayId === 'string' ? obj.params.runwayId : undefined);
      case GroundObjectiveKind.SuppressGroup: {
        const ad = this.deps.combat as Partial<CombatPortWithAirDefence>;
        const sec = typeof obj.params.seconds === 'number' ? obj.params.seconds : 60;
        return (ad.siteSuppressedSec?.(String(obj.params.group)) ?? 0) >= sec;
      }
      case MissionObjectiveKind.SurviveTime: {
        const seconds = obj.params.seconds;
        if (typeof seconds !== 'number') return false;
        return this.simTimeSecInternal >= seconds;
      }
      default:
        return false;
    }
  }

  private playerIsNearRunway(airportId: string, runwayId: string, playerState: EntityState): boolean {
    const runway: RunwayInfo | undefined = this.deps.navDb.getRunway(airportId, runwayId);
    if (!runway) return false;
    const dx = playerState.pos.x - runway.thresholdPos.x;
    const dz = playerState.pos.z - runway.thresholdPos.z;
    const distM = Math.sqrt(dx * dx + dz * dz);
    return distM <= runway.lengthM;
  }

  // ---- snapshot / events ----

  writeSnapshot(out: Float64Array): void {
    const playerId = this.playerEntityIdInternal;
    const rec = playerId !== NO_ENTITY_ID ? this.aircraft.get(playerId) : undefined;
    const state = playerId !== NO_ENTITY_ID ? this.pool.get(playerId) : undefined;
    const hud = this.hudScratch;
    if (rec && state) {
      const t = rec.telemetry;
      hud.iasMps = t.iasMps;
      hud.tasMps = t.tasMps;
      hud.mach = t.mach;
      hud.altMslM = t.altMslM;
      hud.altAglM = t.altAglM;
      hud.aoaRad = t.alphaRad;
      hud.betaRad = t.betaRad;
      hud.gLoad = t.gLoad;
      // headingRad/pitchRad/rollRad are filled by FlightModelPort.computeTelemetry
      // (flightModelAdapter.ts / module 02) using the SAME extraction formula
      // this file's own hudTelemetry.ts restates for testing (10-core-worker.md
      // section 4.8) — World reads them straight from telemetry rather than
      // recomputing, so there is exactly one place that does the trig.
      hud.headingRad = t.headingRad;
      hud.pitchRad = t.pitchRad;
      hud.rollRad = t.rollRad;
      hud.vspeedMps = t.vspeedMps;
      hud.fuelKg = t.fuelKg;
      hud.thrustFrac = t.thrustFrac;
      hud.gearPos = state.gearPos;
      hud.weaponIdx = WeaponKindCode[rec.combat.selectedWeapon];
      hud.selectedStore = Math.max(0, STORE_IDS.indexOf(rec.combat.selectedStoreId ?? ''));
      hud.selectedCount = rec.combat.selectedStoreCount ?? 0;
      hud.gunRounds = rec.combat.ammoGun;
      hud.chaff = rec.combat.chaff ?? 0;
      hud.flares = rec.combat.flares ?? 0;
      const c = rec.combat;
      hud.agMode = c.agMode ?? 0;
      hud.ccipX = c.agImpactWorld?.x ?? 0;
      hud.ccipY = c.agImpactWorld?.y ?? 0;
      hud.ccipZ = c.agImpactWorld?.z ?? 0;
      hud.spiValid = c.spiValid ? 1 : 0;
      hud.spiX = c.spiWorld?.x ?? 0;
      hud.spiY = c.spiWorld?.y ?? 0;
      hud.spiZ = c.spiWorld?.z ?? 0;
      hud.agTimeSec = c.agTimeSec ?? 0;
      hud.agCrossM = c.agCrossTrackM ?? 0;
      hud.podFlags = c.podFlags ?? 0;
      hud.podX = c.podPoint?.x ?? 0;
      hud.podY = c.podPoint?.y ?? 0;
      hud.podZ = c.podPoint?.z ?? 0;
      hud.podFovDeg = c.podFovDeg ?? 0;
      hud.podRangeM = c.podRangeM ?? 0;
      hud.dlz = c.dlz ?? 0;
      hud.targetId = rec.combat.lockedTargetId ?? NO_ENTITY_ID;
      // Range/closure to the designated target, straight from the two entity states (previously
      // hardcoded to 0, so the HUD target box always read "0M +0").
      const target = hud.targetId !== NO_ENTITY_ID ? this.getEntityState(hud.targetId) : undefined;
      if (target && target.alive) {
        const dx = target.pos.x - state.pos.x;
        const dy = target.pos.y - state.pos.y;
        const dz = target.pos.z - state.pos.z;
        const range = Math.sqrt(dx * dx + dy * dy + dz * dz);
        hud.targetRangeM = range;
        hud.closureMps =
          range > 1e-6
            ? -((target.vel.x - state.vel.x) * dx + (target.vel.y - state.vel.y) * dy + (target.vel.z - state.vel.z) * dz) / range
            : 0;
      } else {
        hud.targetRangeM = 0;
        hud.closureMps = 0;
      }
      hud.lockState = LockStateCode[rec.combat.lockState];
      hud.warningBits = rec.activeWarningBits;
      this.ilsDeviationAt(state.pos);
      hud.ilsLoc = this.ilsScratch.loc;
      hud.ilsGs = this.ilsScratch.gs;
      hud.pipperX = rec.combat.aimPointWorld.x;
      hud.pipperY = rec.combat.aimPointWorld.y;
      hud.pipperZ = rec.combat.aimPointWorld.z;
      hud.pipperValid = rec.combat.aimPointValid ? 1 : 0;
      hud.tankFuelKg = (state.dropTankCount ?? 0) > 0 ? (state.dropTankFuelKg ?? 0) : -1;
      hud.serviceState = this.service.state;
      hud.serviceFuelFrac = this.service.fuelFrac;
      hud.serviceArmFrac = this.service.armFrac;
      // The player's radar and its track list (nearest first).
      hud.radarMode = RadarModeCode[rec.combat.radarMode ?? 'rws'];
      hud.radarMaxRangeM = rec.combat.radarMaxRangeM ?? 0;
      hud.radarScanAzRad = rec.combat.radarScanAzRad ?? 0;
      hud.apFlags = autopilotFlags(this.ap, t);
      hud.apHdgRad = this.ap.hdgRad;
      hud.apAltM = this.ap.altM;
      hud.apVsMps = this.ap.vsMps;
      hud.apSpdMps = this.ap.spdMps;
      hud.apThrottle = this.ap.throttle;
      const contacts = (this.deps.combat as Partial<CombatPortWithContacts>).getContacts?.(playerId) ?? [];
      const order = this.trackOrderScratch;
      order.length = 0;
      for (let i = 0; i < contacts.length; i++) order.push(i);
      order.sort((a, b) => contacts[a]!.rangeM - contacts[b]!.rangeM);
      const n = Math.min(order.length, MAX_SNAPSHOT_TRACKS);
      for (let k = 0; k < n; k++) {
        const c = contacts[order[k]!]!;
        const o = k * SNAPSHOT_TRACK_STRIDE;
        const identity = c.identity ?? (c.identified ? (c.team === state.team ? 'friend' : 'hostile') : 'unknown');
        let flags = c.memory ? SnapshotTrackFlag.Memory : 0;
        if (c.id === rec.combat.lockedTargetId) flags |= SnapshotTrackFlag.Designated;
        if (c.id === rec.combat.lockedTargetId && rec.combat.lockState === 'locked') flags |= SnapshotTrackFlag.Locked;
        hud.tracks[o + SnapshotTrack.ID] = c.id;
        hud.tracks[o + SnapshotTrack.X] = c.pos.x;
        hud.tracks[o + SnapshotTrack.Y] = c.pos.y;
        hud.tracks[o + SnapshotTrack.Z] = c.pos.z;
        hud.tracks[o + SnapshotTrack.VX] = c.vel.x;
        hud.tracks[o + SnapshotTrack.VZ] = c.vel.z;
        hud.tracks[o + SnapshotTrack.IDENTITY] = TrackIdentityCode[identity];
        hud.tracks[o + SnapshotTrack.FLAGS] = flags;
      }
      hud.trackCount = n;
      // Radar-warning receiver contacts.
      const rwr = rec.combat.rwr ?? [];
      const nr = Math.min(rwr.length, MAX_RWR_CONTACTS);
      for (let k = 0; k < nr; k++) {
        const c = rwr[k]!;
        const o = k * SNAPSHOT_RWR_STRIDE;
        hud.rwr![o + SnapshotRwr.SYMBOL] = c.symbol;
        hud.rwr![o + SnapshotRwr.BEARING_RAD] = c.bearingRad;
        hud.rwr![o + SnapshotRwr.STATE] = c.state;
        hud.rwr![o + SnapshotRwr.RANGE_M] = c.rangeM;
      }
      hud.rwrCount = nr;
    }
    for (const [id, r] of this.aircraft) {
      const st = this.pool.get(id);
      if (st) {
        const sent = id === this.remote?.id ? this.remote.stores : undefined;
        if (sent) [st.stores, st.storesB] = sent;
        if (sent) continue;
        this.packStores(id, r.aircraftDefId, st, this.storesScratch);
        st.stores = this.storesScratch.a;
        st.storesB = this.storesScratch.b;
      }
    }
    writeSnapshotBuffer(this.pool, playerId, this.tickInternal, this.simTimeSecInternal, hud, out);
    this.writeHudExt(out, state);
  }

  private playerLoadoutMemo: { mission: unknown; defId: string; loadout: LoadoutPreset | undefined; tanks: TankLoad } | undefined;

  /** The player's store fit from the mission: its custom fit, else its preset, else the aircraft's default. */
  private playerLoadout(defId: string): LoadoutPreset | undefined {
    return this.playerFit(defId).loadout;
  }

  /** The drop tanks in the player's fit, full. */
  private playerTanks(defId: string): TankLoad {
    return this.playerFit(defId).tanks;
  }

  private playerFit(defId: string): { loadout: LoadoutPreset | undefined; tanks: TankLoad } {
    const m = this.playerLoadoutMemo;
    if (m && m.mission === this.mission && m.defId === defId) return m;
    const def = getAircraftDefinition(defId);
    const ps = this.mission?.playerStart;
    const loadout = def ? resolveLoadout(def, ps?.loadoutId, ps?.loadout) : undefined;
    const memo = { mission: this.mission, defId, loadout, tanks: loadoutTanks(loadout) };
    this.playerLoadoutMemo = memo;
    return memo;
  }

  /**
   * An aircraft's carried stores for the snapshot (contracts/core.ts STORES layout): its loadout's
   * store on each station, with the missiles still on it (from combat) and the drop tanks only
   * while attached.
   */
  private readonly storesScratch = { a: 0, b: 0 };
  private readonly storeSlotsScratch: number[] = [];

  /** The stations' fit the aircraft flies with (the player's chosen one, the AI's own, else the default). */
  private loadoutOf(id: EntityId, defId: string): LoadoutPreset | undefined {
    const def = getAircraftDefinition(defId);
    if (!def) return undefined;
    return id === this.playerEntityIdInternal ? this.playerLoadout(defId) : (this.aircraft.get(id)?.loadout ?? getLoadout(def));
  }

  /** The aircraft just jettisoned its drop tanks: they leave their stations as falling stores. */
  private releaseTanks(state: EntityState, defId: string, fuelKgTotal: number): void {
    const def = getAircraftDefinition(defId);
    const loadout = this.loadoutOf(state.id, defId);
    if (!def?.stations || !loadout) return;
    const stations: { station: StationDef; storeId: string }[] = [];
    for (const st of def.stations) {
      const fit = loadout.fit[st.id];
      if (fit && FUEL_TANKS[fit.store]) stations.push({ station: st, storeId: fit.store });
    }
    this.jettisoned.releaseTanks(this.pool, state, stations, fuelKgTotal, subSeed(this.missionSeedInternal, 'jettison:' + this.jettisonSerial++));
  }

  private packStores(id: EntityId, defId: string, state: EntityState, out: { a: number; b: number }): void {
    const slots = this.storeSlotsScratch;
    slots.length = 0;
    const def = getAircraftDefinition(defId);
    if (def?.stations) {
      const loadout = this.loadoutOf(id, defId);
      const combat = this.deps.combat as Partial<CombatPortWithStores>;
      for (const st of def.stations) {
        if (st.id === 'gun') continue;
        if (slots.length >= MAX_STORE_SLOTS) break;
        const fit = loadout?.fit[st.id];
        const code = fit ? STORE_IDS.indexOf(fit.store) : -1;
        if (fit && code > 0) {
          const w = WEAPONS[fit.store];
          // Tanks while attached; pods (rounds per store) as pods; others as stores left.
          const count = FUEL_TANKS[fit.store] ? ((state.dropTankCount ?? 0) > 0 ? fit.count : 0) : w?.roundsPerStore ? fit.count : (combat.stationCount?.(id, st.id) ?? fit.count);
          const rack = fit.count < 2 ? StoreRack.Single : w && (w.kind === 'ir_missile' || w.kind === 'radar_missile') ? StoreRack.TwinRail : StoreRack.MultiRack;
          slots.push(packStoreSlot(code, count, rack));
        } else {
          slots.push(0);
        }
      }
    }
    packStoreSlots(slots, out);
  }

  /** ILS deviation from the nearest runway whose ILS cone the aircraft is in (0, 0 if none). */
  private ilsDeviationAt(playerPos: Vec3Like): void {
    const out = this.ilsScratch;
    out.loc = 0;
    out.gs = 0;
    // A mission's airdrop approach comes first: inside its beam the needles fly it.
    const drop = this.mission?.dropApproach;
    if (drop && dropBeamAt(playerPos, drop, this.dropBeam).valid) {
      out.loc = this.dropBeam.loc;
      out.gs = this.dropBeam.gs;
      return;
    }
    let bestSq = Infinity;
    for (const airport of this.deps.navDb.listAirports()) {
      for (const runway of airport.runways) {
        if (!runway.ils) continue;
        const dx = playerPos.x - runway.thresholdPos.x;
        const dz = playerPos.z - runway.thresholdPos.z;
        const distSq = dx * dx + dz * dz;
        if (distSq > 40000 * 40000 || distSq >= bestSq) continue;
        const r = computeIlsDeviation(playerPos, runway.ils, this.ilsTry);
        if (r.loc === 0 && r.gs === 0) continue;
        bestSq = distSq;
        out.loc = r.loc;
        out.gs = r.gs;
      }
    }
  }

  drainEvents(out: SimEvent[]): number {
    const n = this.eventQueue.drainInto(out);
    this.remote?.observe(out, n);
    return n;
  }
}

export const createWorld: CreateWorld = (deps: WorldDependencies) => new WorldImpl(deps);
