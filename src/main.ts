/// <reference types="vite/client" />
/**
 * src/main.ts — app entry point: creates both workers, wires
 * src/render/src/hud/src/input/src/ui, drives requestAnimationFrame, resize,
 * visibility pause. See 10-core-worker.md section 4.10 (this file has no
 * contract of its own — see 00-architecture.md section 12 step 4's flagged
 * exception — so it is written directly against the real, now-implemented
 * exports of modules 04/08/09/11 rather than a contracts/*.ts file).
 */

import { AimingHelp, AirdropStateCode, HUD_AIRDROP_OFFSET, SnapshotHudAirdrop, AutopilotFlag, EntityFlag, HUD_BLOCK_START, SnapshotEntity, entityFieldOffset, unpackEngines, unpackUnits4, HUD_EXT_BASE, LIGHT_MODES, LockStateCode, NO_ENTITY_ID, PodFlag, RadarModeCode, ServiceStateCode, SnapshotHud, SnapshotHudExt, SpeedUnit, WarningBit, WeaponKindCode, WeatherMode, type AutopilotAction } from './contracts/core';
import type {
  AiDifficulty,
  EntityId,
  Mission,
  MissionEndedEvent,
  PilotInputs,
  QualityTier,
  SimCommandMessage,
  SimDuelInMessage,
  SimEventsMessage,
  SimInitMessage,
  SimReleaseBufferMessage,
  SimSnapshotMessage,
  SimToMainMessage,
} from './contracts/core';
import type { MainToTerrainMessage, SimEvent, TerrainToMainMessage } from './contracts/core';
import type { MainToTerrainMessageExt, TerrainToMainMessageExt, AirportFlattenZone, TerrainParams } from './contracts/terrain';
import type { AirportLayout } from './contracts/airport';
import { CameraMode } from './contracts/render';
import type { CameraState, CockpitAction, HudRenderer, HudSteerpoint, SceneEnvironment, SceneRenderer, ShowcaseFrame } from './contracts/render';
import { createMissionScript, type MissionScript, type ScriptAtmosphere, type ScriptFrame } from './script';
import { createRadioPlayer } from './script/radioPlayer';
import type { PlayerInputSystem } from './contracts/input';
import { RebindDeviceKind } from './contracts/input';
import type { BindableAction, DebriefStats, LoadingScreenHandle, OrientationPromptHandle, ScreenHandle, SettingsScreenHandle, SettingsState, CameraSettings } from './contracts/ui';
import { MissionOutcome, DEFAULT_CAMERA_SETTINGS } from './contracts/ui';
import type { ChunkManager } from './contracts/terrain';
import type { SnapshotEntityView } from './contracts/sim';

import { createSceneRenderer } from './render';
import { createHudRenderer } from './hud';
import { buildHudAirbases, homeAirportIdFor } from './hud/airbaseMarkers';
import { buildSteerpoints, buildStructureSteerpoints, revealFiringGroup } from './hud/steerpoints';
import { createPlayerInputSystem } from './input';
import {
  createMainMenu,
  createSettingsScreen,
  createPauseMenu,
  createDebriefScreen,
  createLoadingScreen,
  mountOrientationPrompt,
  detectQualityTier,
  createFreeFlightSetup,
  createMissionList,
  createBriefing,
  createControlsScreen,
  createDeviceNotice,
  isTouchFirstDevice,
  registerServiceWorker,
  feedbackUrl,
  keyLabel,
  DEFAULT_FREE_FLIGHT,
  type FreeFlightSetup,
  type MissionProgress,
  type LoadoutSelection,
  type ControlGroup,
} from './ui';
import './ui/ui.css';
import { startAnalytics } from './ui/analytics';
import { createReleaseTone } from './ui/releaseTone';
import { createAudioBus, DEFAULT_AUDIO_VOLUMES, type AudioVolumes } from './ui/audio/audioBus';
import { createRwrTonePlayer } from './ui/audio/rwrTones';
import { createVoiceWarningState, stepVoiceWarnings, type VoiceLineDef } from './ui/audio/voiceWarnings';
import { createVoicePlayer } from './ui/audio/voicePlayer';
import { createAmbience } from './ui/audio/ambience';
import { airToAirScene, approachScene, lowPassScene, nightDepartureScene, taxiScene, type ShowcaseScene } from './ui/showcase';
import { REEL_SHOTS } from './ui/reel';
import { C17_HANGAR_FIT, C17_HANGAR_SUBJECT, createHangarScene, findHangarBay, type HangarScene } from './ui/hangarView';
import { DEFAULT_TRANSPORT_LOAD, normalizeTransportLoad, withTransportLoad, type TransportLoad, type TransportLoadView } from './ui/transportLoad';
import type { LoadoutView } from './ui/loadoutEditor';
import type { LoadoutFit } from './aircraft/loadout';
import { PROMO_SHOTS } from './ui/promo';
import { createFlightOverlay, hintText, pickHint, type FlightOverlay, type HintId, type HintKeys } from './ui/flightOverlay';
import { DEFAULT_INPUT_MAP_DATA } from './input/inputMap';
import { DUEL_IN_MENU, DUEL_SERVER, NEW_DUEL_HASH, duelCodeOf, joinDuel, newDuelCode, type DuelEnd, type DuelSession } from './net/duel';
import { createDuelLobby } from './ui/duelLobby';
import { BASES, DOGFIGHT, DOGFIGHT_LEVELS, FRIEND_DUEL, MISSIONS, TRAINING, baseInfo, freeFlightMission, friendDuelMission, isFreeFlightAircraft, isTraining, missionEntry, missionKind, missionLocked, playableMissions, trainingEntry, type BaseId } from './core/missions/catalogue';
import { createActionBar, type ActionBar, type ActionId } from './ui/actionBar';
import { createToastStack, type ToastStack } from './ui/toasts';
import { createSystemNotices } from './ui/systemNotices';
import { flapSetting } from './hud/flapStatus';
import { createLessonBriefing, createTrainingList } from './ui/training';
import { campaignMissionOpen, campaignOf } from './core/missions/campaigns';
import { briefingFor } from './briefing';
import { briefingGrid, createBriefingIntro, type BriefingIntro } from './briefing/intro';
import type { BriefingScript } from './briefing/script';
import type { PromptControl } from './script';
import { createChunkManager } from './terrain';
import { buildCoastProfile, createHeightSampler } from './terrain';
import { RIVER_FLOATS, packRiver } from './terrain/riverMath';
import { ESTUARY_FLOATS, packEstuary } from './terrain/coastMath';
import { buildAlpineEnvironment } from './terrain/himalaya';
import { createAirportNavDb, isUnpaved } from './airport';
import { buildPavementGeometry } from './airport/pavementGeometry';
import { buildAirfieldMask, type AirfieldMask } from './airport/airfieldMask';
import { buildAirfieldAids, type AirfieldAids } from './airport/airfieldAids';
import { activeRunway, buildTaxiGraph, routeToRunway, routeToStand, type TaxiGraph } from './airport/taxiGraph';
import { getAircraftDefinition, tejasDefinition } from './aircraft';
import { isBuiltinMissionId, resolveBuiltinMission, type BuiltinMissionId } from './core/missions/index';
import { GROUND_UNIT_TYPES } from './catalog';
import { readSnapshotEntity, readSnapshotHeader } from './core/snapshotReader';
import { buildKeyBindingsFromInputMap, isAxisRebindMiscapturePositive, targetForBindableAction } from './core/inputBindingsAdapter';

// -----------------------------------------------------------------------------
// Settings persistence (10-core-worker.md section 4.10.2).
// -----------------------------------------------------------------------------

interface PersistedSettings {
  qualityTierOverride: QualityTier | 'auto';
  version: 1;
  /**
   * Result of the last auto-detection (detectQualityTier), cached so the ~2.5s/300k-triangle GPU
   * benchmark (src/ui/benchmark.ts) only ever has to run once per browser instead of on every
   * single page load — it was previously unconditional whenever qualityTierOverride === 'auto'
   * (the default), which is what made every load "lag the entire browser and PC" for its
   * duration. Optional so old saved data (from before this field existed) still parses fine.
   */
  cachedAutoTier?: QualityTier;
  /** HUD airspeed-tape display unit (src/ui/settings.ts's "Speed unit" control). Optional so old saved data (from before this field existed) still parses fine; missing means 'ms', matching SnapshotHud.IAS_MPS's own wire unit. */
  speedUnit?: SpeedUnit;
  /** src/ui/settings.ts's "AoA limiter" control; see PilotInputs.alphaLimiterDisabled's doc comment. Optional so old saved data still parses fine; missing means the limiter stays enabled (the safe default). */
  alphaLimiterEnabled?: boolean;
  /** src/ui/settings.ts's old "Weather" on/off control. Optional so old saved data still parses; missing means on. */
  weatherEnabled?: boolean;
  /** src/ui/settings.ts's "Weather" choice; missing = 'clear' (or 'off' if weatherEnabled was false). */
  weatherMode?: WeatherMode;
  /** src/ui/settings.ts's "Time of day" (hours); missing = 10.5. */
  timeOfDayH?: number;
  /** Mouse sensitivity multiplier (Settings -> Controls); missing = 1. */
  mouseSensitivity?: number;
  /** First-flight hints in flight (Settings -> Gameplay); missing = on. */
  hintsEnabled?: boolean;
  /** On-screen buttons in flight (Settings -> Gameplay); missing = on. */
  actionBar?: boolean;
  /** Bombing aiming help (Settings -> Gameplay); missing = 'cues'. */
  aimingHelp?: AimingHelp;
  /** Centre HUD (pitch ladder, flight-path marker) in the outside views (Settings -> Gameplay); missing = on. */
  centreHudOutside?: boolean;
  /** The cinematic intro before a campaign mission (Settings -> Gameplay); missing = on. */
  missionIntros?: boolean;
  /** Control rates, multipliers 0.5..1.5 (Settings -> Controls); missing = 1 each. */
  controlRates?: { pitch: number; roll: number; yaw: number };
  /** Camera look / zoom (Settings -> Controls); missing = DEFAULT_CAMERA_SETTINGS. */
  camera?: CameraSettings;
  /** Sound volumes, 0..1 (Settings -> Audio); missing = DEFAULT_AUDIO_VOLUMES. */
  audio?: AudioVolumes;
}

function loadPersistedSettings(): PersistedSettings | undefined {
  try {
    const raw = localStorage.getItem('tejas.settings.v1');
    if (!raw) return undefined;
    const parsed = JSON.parse(raw) as Partial<PersistedSettings>;
    if (parsed.version !== 1 || typeof parsed.qualityTierOverride !== 'string') return undefined;
    if (parsed.cachedAutoTier !== undefined && typeof parsed.cachedAutoTier !== 'string') return undefined;
    if (parsed.speedUnit !== undefined && typeof parsed.speedUnit !== 'string') return undefined;
    if (parsed.alphaLimiterEnabled !== undefined && typeof parsed.alphaLimiterEnabled !== 'boolean') return undefined;
    if (parsed.weatherEnabled !== undefined && typeof parsed.weatherEnabled !== 'boolean') return undefined;
    if (parsed.weatherMode !== undefined && !(Object.values(WeatherMode) as string[]).includes(parsed.weatherMode)) delete parsed.weatherMode;
    if (parsed.timeOfDayH !== undefined && !(typeof parsed.timeOfDayH === 'number' && parsed.timeOfDayH >= 0 && parsed.timeOfDayH <= 24)) delete parsed.timeOfDayH;
    if (parsed.centreHudOutside !== undefined && typeof parsed.centreHudOutside !== 'boolean') delete parsed.centreHudOutside;
    if (parsed.missionIntros !== undefined && typeof parsed.missionIntros !== 'boolean') delete parsed.missionIntros;
    if (parsed.aimingHelp !== undefined && !(Object.values(AimingHelp) as string[]).includes(parsed.aimingHelp)) delete parsed.aimingHelp;
    const au = parsed.audio;
    if (au !== undefined && !(typeof au === 'object' && au !== null && [au.master, au.voice, au.tones, au.ambience].every((v) => typeof v === 'number' && v >= 0 && v <= 1))) delete parsed.audio;
    const cr = parsed.controlRates;
    if (cr !== undefined && !(typeof cr === 'object' && cr !== null && [cr.pitch, cr.roll, cr.yaw].every((v) => typeof v === 'number' && Number.isFinite(v)))) delete parsed.controlRates;
    return parsed as PersistedSettings;
  } catch {
    return undefined;
  }
}

/**
 * Merges `s` onto whatever is already persisted rather than overwriting it outright — every call
 * site here only ever intends to update the field(s) it actually knows about (e.g. onChange's
 * quality-tier save doesn't know the cached benchmark tier; boot's benchmark-fallback save
 * doesn't know the player's speed-unit choice), so a plain overwrite silently drops any OTHER
 * optional field a different call site previously wrote (found by live-testing: switching the
 * speed unit, then reloading twice, reverted it back to m/s because the intervening boot-time
 * quality-tier save had overwritten the whole record without it). Merging keeps each optional
 * field's last-written value until something explicitly changes it again.
 */
function savePersistedSettings(s: PersistedSettings): void {
  try {
    const merged: PersistedSettings = { ...loadPersistedSettings(), ...s };
    localStorage.setItem('tejas.settings.v1', JSON.stringify(merged));
  } catch {
    // Storage unavailable/full — silently ignored, matches this project's
    // "never throw for ordinary bad/missing data" convention.
  }
}

// -----------------------------------------------------------------------------
// App state machine (10-core-worker.md section 4.10.1).
// -----------------------------------------------------------------------------

type AppState = 'boot' | 'mainMenu' | 'missionSelect' | 'duelLobby' | 'loading' | 'gameplay' | 'paused' | 'debrief';

let appState: AppState = 'boot';
let currentScreen: ScreenHandle | undefined;
let orientationPrompt: OrientationPromptHandle | undefined;
let uiRoot: HTMLElement;
let renderCanvas: HTMLCanvasElement;
let hudCanvas: HTMLCanvasElement;

let renderer: SceneRenderer;
let hud: HudRenderer;
let inputSystem: PlayerInputSystem;
let chunkManager: ChunkManager;
let currentQualityTier: QualityTier;
let currentSpeedUnit: SpeedUnit = SpeedUnit.Mps;
let currentMission: Mission | undefined;
/** Settings "Weather" choice; 'off' = clear sky and calm air. */
let weatherMode: WeatherMode = 'clear';
/** Settings "Time of day", hours. */
// Dev aid: ?tod=21.5 starts a ?mission= flight at that hour (checking night lighting).
const DEV_TOD_H = ((): number | undefined => {
  const v = Number(new URLSearchParams(location.search).get('tod') ?? 'NaN');
  return Number.isFinite(v) && v >= 0 && v <= 24 ? v : undefined;
})();
let timeOfDayH = DEV_TOD_H ?? 10.5;
/** The on-screen buttons in flight (src/ui/actionBar.ts), and whether they are on (Settings -> Gameplay). */
let actionBar: ActionBar | undefined;
let actionBarEnabled = true;
/** Small system notices (gear, flaps, ramp...: src/ui/systemNotices.ts) and the player's flap detent names (undefined: no flaps). */
let systemToasts: ToastStack | undefined;
const systemNotices = createSystemNotices();
let playerFlapNames: readonly string[] | undefined;
const hlScratch = [0, 0, 0, 0];
const n1Scratch = [0, 0, 0, 0];
const revScratch = [0, 0, 0, 0];
/** The player's engines' N1 and reversers for the engine sound (multi-engine aircraft). */
const audioN1 = [0, 0, 0, 0];
const audioRev = [0, 0, 0, 0];

/** Camera and radar-scope range changes this flight (Flight School counts them). */
let cameraChangeCount = 0;
let radarRangeChangeCount = 0;
/** A lesson has ended itself (Flight School: MissionScript.outcome). */
let scriptEnded = false;
/** Seeds dynamic weather: a new random sequence every mission. */
const newWeatherSeed = (): number => Math.floor(Math.random() * 4294967296) >>> 0;
/** First-flight hints (Settings -> Gameplay). */
let hintsEnabled = true;
/** Exterior light mode (LIGHT_MODES index), cycled with L; nav + strobes at the start of a flight. */
const DEFAULT_LIGHT_MODE = 2;
/** Master arm (3D cockpit switch): SAFE blocks the trigger and missile launch. Armed by default. */
let masterArm = true;
/** Sound (src/ui/audio): one context and mix; the CCRP release tone (src/ui/releaseTone.ts), the
 *  RWR tones, the voice warnings, and the engine, wind and weapons. */
const audioBus = createAudioBus();
const releaseTone = createReleaseTone(audioBus);
const rwrTones = createRwrTonePlayer(audioBus);
/**
 * The site's root (where public/ is served): the game page is /play/, and the build's relative
 * BASE_URL ('./') would resolve against it (/play/audio/... is a 404). As the Tejas model's URL does.
 */
const SITE_ROOT = new URL('../', document.baseURI).href;
const voicePlayer = createVoicePlayer(audioBus, SITE_ROOT);
/** The scripted missions' radio (src/script): the voice and the subtitles. */
const radioPlayer = createRadioPlayer(audioBus, SITE_ROOT, (tx, ms) => flightOverlay?.showRadio(tx.from, tx.text, !!tx.own, ms));
/** The flying mission's script (src/script), if it has one; the HUD's own steerpoints under its markers. */
let missionScript: MissionScript | undefined;
let baseSteerpoints: HudSteerpoint[] = [];
/** Hidden ground groups (MissionGroundGroup.hidden) that have given themselves away by firing. */
const revealedGroups = new Set<string>();

/** A hidden team fired from `pos`: its threat marker goes on the HUD from now on. */
function revealThreatAt(pos: { x: number; z: number }): void {
  const g = revealFiringGroup(currentMission?.groundGroups ?? [], revealedGroups, pos);
  if (!g) return;
  baseSteerpoints = [...baseSteerpoints, ...buildSteerpoints([{ ...g, hidden: false }], worldHeightAt ?? (() => 0))];
  hud.setSteerpoints(baseSteerpoints);
}
let debriefTimer: ReturnType<typeof setTimeout> | undefined;
const ambience = createAmbience(audioBus);
let voiceWarnings = createVoiceWarningState();
/** In a cockpit view at the last audio update (Betty is cut off on leaving it). */
let bettyWasInCockpit = true;
const voiceSay: VoiceLineDef[] = [];
let lastAudioSimSec = -1;
/** One-shot presses from cockpit controls, added to the next frame's pilot inputs (frames left). */
const cockpitPulse = { cycleWeapon: 0, cycleTarget: 0, radarModeCycle: 0, jettisonTanks: 0, requestService: 0, flare: 0, chaff: 0, airdrop: 0 };
/** The player's aircraft has a cargo group on the action bar (a ramp, an airdrop rig or a fuel jettison). */
let playerCargoControls = false;
/** Bumped at every spawn and rearm, so the cockpit starts counting gun rounds again. */
let lightMode = DEFAULT_LIGHT_MODE;
/** Objective tracker, event messages and hints over the HUD (src/ui/flightOverlay.ts). */
let flightOverlay: FlightOverlay | undefined;
let hintsDone = new Set<HintId>();
let playerMissilesFired = 0;
let banditsTotal = 0;
let lastWarningBits = 0;
let lastTankFuelKg = -1;
let playerEntityId: EntityId = NO_ENTITY_ID;
let sessionStartSimTimeSec = 0;
let latestSimTimeSec = 0;

// Session-wide combat-stat counters for DebriefStats (11-ui.md's own doc
// comment: "no module owns a dedicated combat-stats aggregate... src/main.ts
// is the natural place").
let statKills = 0;
let statGroundKills = 0;
let statDeaths = 0;
let statShotsFiredGun = 0;
let statShotsHitGun = 0;
let statMissilesFired = 0;
let statMissilesHit = 0;

const simWorker = new Worker(new URL('./core/sim.worker.ts', import.meta.url), { type: 'module' });
const terrainWorker = new Worker(new URL('./terrain/terrain.worker.ts', import.meta.url), { type: 'module' });

const scriptEntityScratch: SnapshotEntityView = {
  id: NO_ENTITY_ID,
  kind: 'aircraft',
  team: 0,
  pos: { x: 0, y: 0, z: 0 },
  rot: { x: 0, y: 0, z: 0, w: 1 },
  vel: { x: 0, y: 0, z: 0 },
  omega: { x: 0, y: 0, z: 0 },
  alive: false,
  hp: 0,
  fuelKg: 0,
  elevonL: 0,
  elevonR: 0,
  rudder: 0,
  gearPos: 0,
  throttle: 0,
  afterburnerOn: false,
  flags: 0,
};
const entityViewScratch: SnapshotEntityView = {
  id: NO_ENTITY_ID,
  kind: 'aircraft',
  team: 0,
  pos: { x: 0, y: 0, z: 0 },
  rot: { x: 0, y: 0, z: 0, w: 1 },
  vel: { x: 0, y: 0, z: 0 },
  omega: { x: 0, y: 0, z: 0 },
  alive: false,
  hp: 0,
  fuelKg: 0,
  elevonL: 0,
  elevonR: 0,
  rudder: 0,
  gearPos: 0,
  throttle: 0,
  afterburnerOn: false,
  flags: 0,
};

/** Closes the controls or settings opened over a screen: a friend duel can end under them. (Harmless when already closed.) */
let closeOverlay: (() => void) | undefined;

function destroyCurrentScreen(): void {
  closeOverlay?.();
  closeOverlay = undefined;
  currentScreen?.destroy();
  currentScreen = undefined;
}

// -----------------------------------------------------------------------------
// Menus and flights: main menu -> Free Flight setup, or Missions -> briefing; loading (the
// flight waits, paused, for Start); flight; pause; debrief. Screen text lives in src/ui and
// src/core/missions/catalogue.ts.
// -----------------------------------------------------------------------------

/** What the player chose to fly; replayed by Restart, Fly again and Continue. */
type Flight = { kind: 'free'; setup: FreeFlightSetup } | { kind: 'mission'; id: BuiltinMissionId; difficulty: AiDifficulty; loadout: LoadoutSelection; transport?: TransportLoad };
let currentFlight: Flight | undefined;

const STORAGE = {
  freeFlight: 'tejas.freeFlight.v1',
  progress: 'tejas.progress.v1',
  lastFlight: 'tejas.lastFlight.v1',
  missionPrefs: 'tejas.missionPrefs.v1',
} as const;

function loadJson<T>(key: string): T | undefined {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : undefined;
  } catch {
    return undefined;
  }
}
function saveJson(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Storage unavailable or full: the choice just isn't remembered.
  }
}

const isWeather = (w: unknown): w is WeatherMode => typeof w === 'string' && (Object.values(WeatherMode) as string[]).includes(w);

/** The saved Free Flight setup, with anything unknown replaced by the default. */
function savedFreeFlight(): FreeFlightSetup {
  const s = loadJson<Partial<FreeFlightSetup>>(STORAGE.freeFlight) ?? {};
  const d = DEFAULT_FREE_FLIGHT;
  return {
    baseId: BASES.some((b) => b.id === s.baseId && !b.locked) ? (s.baseId as BaseId) : d.baseId,
    start: s.start === 'parked' || s.start === 'runway' || s.start === 'air' ? s.start : d.start,
    timeOfDayH: typeof s.timeOfDayH === 'number' && s.timeOfDayH >= 0 && s.timeOfDayH <= 24 ? s.timeOfDayH : d.timeOfDayH,
    weather: isWeather(s.weather) && s.weather !== 'off' ? s.weather : d.weather,
    loadout: s.loadout && typeof s.loadout === 'object' ? s.loadout : d.loadout,
    ...(isFreeFlightAircraft(s.aircraftId) ? { aircraftId: s.aircraftId } : {}),
    ...(s.transport !== undefined ? { transport: normalizeTransportLoad(getAircraftDefinition('c-17') ?? tejasDefinition, s.transport) } : {}),
  };
}

function savedProgress(): Record<string, MissionProgress> {
  return loadJson<Record<string, MissionProgress>>(STORAGE.progress) ?? {};
}

function savedLastFlight(): Flight | undefined {
  const f = loadJson<Flight>(STORAGE.lastFlight);
  if (f?.kind === 'free' && f.setup) return baseInfo(f.setup.baseId).locked ? undefined : { kind: 'free', setup: { ...savedFreeFlight(), ...f.setup } };
  // A mission this build has locked is no longer offered to continue.
  if (f?.kind === 'mission' && f.id !== FRIEND_DUEL.id && (missionEntry(f.id) || isTraining(f.id)) && !missionLocked(f.id)) return f;
  return undefined;
}

function flightTitle(f: Flight): string {
  if (f.kind === 'free') return `Free Flight · ${baseInfo(f.setup.baseId).name}${f.setup.aircraftId === 'c-17' ? ' · C-17' : ''}`;
  const t = trainingEntry(f.id);
  if (t) return `Flight School ${t.lesson} · ${t.title}`;
  if (f.id === DOGFIGHT.id) return `${DOGFIGHT.title} · ${f.difficulty[0]!.toUpperCase()}${f.difficulty.slice(1)} enemy`;
  return missionEntry(f.id)?.title ?? 'Mission';
}

function qualityLabel(): string {
  const auto = (loadPersistedSettings()?.qualityTierOverride ?? 'auto') === 'auto';
  const t = currentQualityTier ?? 'medium';
  return `${t[0]!.toUpperCase()}${t.slice(1)}${auto ? ' (auto)' : ''}`;
}

const playerAircraft = tejasDefinition;

function showMainMenu(): void {
  leaveDuel();
  destroyCurrentScreen();
  appState = 'mainMenu';
  startShowcaseSoon();
  const last = savedLastFlight();
  const progress = savedProgress();
  const fb = feedbackUrl({ screen: 'menu', quality: currentQualityTier });
  currentScreen = createMainMenu(
    uiRoot,
    {
      ...(last ? { continueLabel: flightTitle(last) } : {}),
      missionsDone: playableMissions().filter((m) => progress[m.id]?.completed).length,
      missionsTotal: playableMissions().length,
      lessonsDone: TRAINING.filter((l) => progress[l.id]?.completed).length,
      lessonsTotal: TRAINING.length,
      newPilot: !last && Object.keys(progress).length === 0,
      qualityLabel: qualityLabel(),
      ...(fb ? { feedbackUrl: fb } : {}),
    },
    {
      ...(last ? { onContinue: () => launchFlight(last) } : {}),
      onDogfight: () => startDogfight(),
      ...(DUEL_SERVER && DUEL_IN_MENU ? { onFriendDuel: () => openDuel(newDuelCode()) } : {}),
      onFreeFlight: showFreeFlight,
      onMissions: showMissions,
      onTraining: showTraining,
      onSettings: showSettingsOverlay,
      onControls: showControlsOverlay,
    }
  );
}

/** Dogfight now: straight into the air against one AI pilot, no set-up screens. */
function startDogfight(difficulty: AiDifficulty = 'rookie'): void {
  launchFlight({ kind: 'mission', id: DOGFIGHT.id, difficulty, loadout: {} });
}

// -----------------------------------------------------------------------------
// Dogfight a friend (src/net/duel.ts): the lobby with the share link, then both browsers load the
// fight when both are there, and it starts when both have pressed Start. The simulation never pauses
// while the fight is on. Leaving for the main menu leaves the room.
// -----------------------------------------------------------------------------

let duel: DuelSession | undefined;
/** The fight: from both pressing Start until the debrief. */
let duelFight: { meDown: boolean; friendDown: boolean; heardMs: number; warned: boolean } | undefined;
/** The debrief's line about the friend. */
let duelNote: HTMLElement | undefined;
/** The result waits this long, so both see how it ended, and a missile still in the air can make it a draw. */
const DUEL_RESULT_HOLD_MS = 2500;
/** Nothing heard from the friend's browser in a fight: say so, and after longer give up on it. */
const DUEL_QUIET_WARN_MS = 2500;
const DUEL_QUIET_END_MS = 15000;

function duelLink(code: string): string {
  return `${location.origin}${location.pathname}#duel=${code}`;
}

function setHash(hash: string): void {
  history.replaceState(null, '', `${location.pathname}${location.search}${hash}`);
}

function openDuel(code: string): void {
  leaveDuel();
  setHash(`#duel=${code}`);
  let hadFriend = false;
  showDuelLobby('Connecting…');
  const session = joinDuel(code, {
    onPeer: (here) => {
      if (duel !== session) return;
      if (here) {
        hadFriend = true;
        startDuelRound();
      } else {
        stopDuelFlight();
        showDuelLobby(hadFriend ? 'Your friend has left. The same link lets them back in.' : 'Waiting for your friend to open the link…', code);
      }
    },
    onBothReady: () => {
      if (duel !== session || appState !== 'loading') return;
      duelFight = { meDown: false, friendDown: false, heardMs: performance.now(), warned: false };
      resumeFlight();
      flightOverlay?.message('Fight!');
    },
    onRematchAsked: () => {
      if (duelNote) duelNote.textContent = 'Your friend wants a rematch.';
    },
    onState: (msg) => {
      if (duelFight) duelFight.heardMs = performance.now();
      simWorker.postMessage({ type: 'duel', msg } satisfies SimDuelInMessage);
    },
    onEnd: (why) => {
      if (duel === session) duelLost(why, code);
    },
  });
  duel = session;
}

function leaveDuel(): void {
  if (!duel) return;
  duel.close();
  duel = undefined;
  stopDuelFlight();
  setHash('');
}

/** Ends whatever part of the fight is showing (loading, flying or the wait for the result). */
function stopDuelFlight(): void {
  duelFight = undefined;
  duelNote = undefined;
  pendingStart = undefined;
  if (debriefTimer) clearTimeout(debriefTimer);
  debriefTimer = undefined;
  if (currentFlight?.kind === 'mission' && currentFlight.id === FRIEND_DUEL.id) simWorker.postMessage({ type: 'command', command: { kind: 'pause', paused: true } } satisfies SimCommandMessage);
}

function showDuelLobby(status: string, code?: string, problem?: { title: string; retry: () => void }): void {
  destroyCurrentScreen();
  appState = 'duelLobby';
  startShowcaseSoon();
  currentScreen = createDuelLobby(uiRoot, {
    title: problem?.title ?? 'Dogfight a friend',
    status,
    ...(code ? { link: duelLink(code) } : {}),
    onBack: showMainMenu,
    ...(problem ? { action: { label: 'Try again', onClick: problem.retry } } : {}),
  });
}

function duelLost(why: DuelEnd, code: string): void {
  stopDuelFlight();
  duel?.close();
  duel = undefined;
  const text: Record<DuelEnd, string> = {
    full: 'Two players are already in this fight. Ask for a new link.',
    elsewhere: 'This fight is open in another tab.',
    lost: 'The connection to the match server was lost. Check your internet and try again.',
  };
  showDuelLobby(text[why], undefined, { title: why === 'full' ? 'This fight is full' : 'Not connected', retry: () => openDuel(code) });
}

/** The first fight, or a rematch: loads it; Start says this player is ready. */
function startDuelRound(): void {
  if (!duel) return;
  stopDuelFlight();
  duel.nextRound();
  launchFlight({ kind: 'mission', id: FRIEND_DUEL.id, difficulty: 'rookie', loadout: {} });
}

/** In a fight: the friend's browser has gone quiet. */
function tickDuel(nowMs: number): void {
  if (!duel || !duelFight || duelFight.meDown || duelFight.friendDown) return;
  const quiet = nowMs - duelFight.heardMs;
  if (quiet > DUEL_QUIET_END_MS) {
    const { code } = duel;
    duel.close();
    duelLost('lost', code);
  } else if (quiet > DUEL_QUIET_WARN_MS !== duelFight.warned) {
    duelFight.warned = !duelFight.warned;
    flightOverlay?.message(duelFight.warned ? 'No signal from your friend' : 'Your friend is back', duelFight.warned);
  }
}

/** The links into the game: /play/#dogfight, #duel=..., #free, #missions and #training. */
function openHash(): void {
  const code = location.hash === NEW_DUEL_HASH ? newDuelCode() : duelCodeOf(location.hash);
  if (code && DUEL_SERVER) openDuel(code);
  else if (location.hash === '#dogfight') startDogfight();
  else if (location.hash === '#free') showFreeFlight();
  else if (location.hash === '#missions') showMissions();
  else if (location.hash === '#training') showTraining();
}

function showFreeFlight(): void {
  destroyCurrentScreen();
  appState = 'mainMenu';
  currentScreen = createFreeFlightSetup(
    uiRoot,
    { bases: BASES, def: playerAircraft, setup: savedFreeFlight(), openLoadoutView, openTransportView },
    {
      onFly: (setup) => {
        saveJson(STORAGE.freeFlight, setup);
        launchFlight({ kind: 'free', setup });
      },
      onBack: showMainMenu,
    }
  );
}

function showMissions(): void {
  destroyCurrentScreen();
  appState = 'missionSelect';
  currentScreen = createMissionList(uiRoot, { missions: MISSIONS, bases: BASES, progress: savedProgress() }, { onSelect: showBriefing, onBack: showMainMenu });
}

function showTraining(): void {
  destroyCurrentScreen();
  appState = 'missionSelect';
  currentScreen = createTrainingList(uiRoot, { lessons: TRAINING, progress: savedProgress() }, { onSelect: showLessonBriefing, onBack: showMainMenu });
}

function showLessonBriefing(id: string): void {
  const lesson = trainingEntry(id);
  if (!lesson) return showTraining();
  destroyCurrentScreen();
  appState = 'missionSelect';
  const k = inputSystem.inputMap.data.keyboard;
  currentScreen = createLessonBriefing(
    uiRoot,
    {
      lesson,
      total: TRAINING.length,
      keys: {
        pitch: [keyLabel(k.axes.pitch.negative), keyLabel(k.axes.pitch.positive)],
        roll: [keyLabel(k.axes.roll.negative), keyLabel(k.axes.roll.positive)],
        throttle: [keyLabel(k.axes.throttle.positive), keyLabel(k.axes.throttle.negative)],
        afterburner: keyLabel(k.buttons.afterburner),
        camera: keyLabel(k.meta.cameraCycle),
      },
    },
    { onStart: () => launchFlight({ kind: 'mission', id: lesson.id, difficulty: 'rookie', loadout: {} }), onBack: showTraining }
  );
}

function showBriefing(id: string): void {
  const open = playableMissions();
  const index = open.findIndex((m) => m.id === id);
  const entry = open[index];
  if (!entry || !campaignMissionOpen(entry.id, savedProgress(), (m) => !missionLocked(m))) return showMissions();
  const camp = campaignOf(entry.id);
  // The intro's map is sampled in a worker while the player reads the briefing, so it is there at Start.
  if (camp && briefingFor(entry.id) && missionIntrosOn()) void briefingGrid();
  destroyCurrentScreen();
  appState = 'missionSelect';
  const prefs = loadJson<{ difficulty?: AiDifficulty; loadout?: LoadoutSelection; loadouts?: Record<string, LoadoutSelection>; transport?: Record<string, unknown> }>(STORAGE.missionPrefs) ?? {};
  // Each mission remembers its own fit; the default is the mission's (a strike mission starts armed for it).
  const missionDefault = resolveBuiltinMission(entry.id).playerStart.loadoutId;
  const difficulty: AiDifficulty = prefs.difficulty === 'rookie' || prefs.difficulty === 'ace' ? prefs.difficulty : 'veteran';
  const b = inputSystem.inputMap.data.keyboard.buttons;
  const transportDef = entry.transport ? getAircraftDefinition(resolveBuiltinMission(entry.id).playerStart.aircraftId ?? 'c-17') : undefined;
  currentScreen = createBriefing(
    uiRoot,
    {
      entry,
      base: baseInfo(entry.baseId),
      index,
      ...(camp ? { eyebrow: `${camp.campaign.name} · Mission ${camp.slot.slot} of ${camp.campaign.slots.length} · ${missionKind(entry)} · ${baseInfo(entry.baseId).name}` } : {}),
      def: playerAircraft,
      difficulty,
      loadout: prefs.loadouts?.[entry.id] ?? (missionDefault ? { presetId: missionDefault } : {}),
      keys: { target: keyLabel(b.cycleTarget), launch: keyLabel(b.launch), weapon: keyLabel(b.cycleWeapon), gun: keyLabel(b.trigger) },
      ...(transportDef && entry.transport
        ? {
            transport: {
              def: transportDef,
              load: prefs.transport?.[entry.id] !== undefined ? normalizeTransportLoad(transportDef, prefs.transport[entry.id]) : { ...entry.transport },
              keys: { ramp: keyLabel(b.rampToggle), drop: keyLabel(b.launch), dump: keyLabel(b.fuelDump), flare: keyLabel(b.flare), flapsDown: keyLabel(b.flapsDown), flapsUp: keyLabel(b.flapsUp) },
              stick: resolveBuiltinMission(entry.id).playerStart.airdrop?.stick,
            },
          }
        : {}),
    },
    {
      onStart: (d, loadout, transport) => {
        saveJson(STORAGE.missionPrefs, { ...prefs, difficulty: d, loadouts: { ...(prefs.loadouts ?? {}), [entry.id]: loadout }, ...(transport ? { transport: { ...(prefs.transport ?? {}), [entry.id]: transport } } : {}) });
        launchFlight({ kind: 'mission', id: entry.id, difficulty: d, loadout, ...(transport ? { transport } : {}) }, { intro: true });
      },
      onBack: showMissions,
    }
  );
}

/** The key groups for the Controls screen, from the live key map. */
function controlGroups(): ControlGroup[] {
  const k = inputSystem.inputMap.data.keyboard;
  const a = k.axes;
  const b = k.buttons;
  const m = k.meta;
  const L = keyLabel;
  return [
    {
      title: 'Fly',
      rows: [
        { keys: [L(a.pitch.positive)], label: 'Nose up' },
        { keys: [L(a.pitch.negative)], label: 'Nose down' },
        { keys: [L(a.roll.negative), L(a.roll.positive)], label: 'Roll left / right' },
        { keys: [L(a.yaw.negative), L(a.yaw.positive)], label: 'Rudder / steer left, right' },
        { keys: [L(a.throttle.positive)], label: 'Throttle up' },
        { keys: [L(a.throttle.negative)], label: 'Throttle down' },
        { keys: [L(b.afterburner)], label: 'Afterburner (hold)' },
      ],
    },
    {
      title: 'Fight',
      rows: [
        { keys: [L(b.cycleTarget)], label: 'Next target' },
        { keys: [L(b.launch)], label: 'Fire missile (after LOCK)' },
        { keys: [L(b.cycleWeapon)], label: 'Next weapon' },
        { keys: [L(b.trigger)], label: 'Gun (hold)' },
        { keys: [L(b.flare), L(b.chaff)], label: 'Flares / chaff' },
        { keys: [L(m.podView)], label: 'Targeting pod view (arrows slew)' },
        { keys: [L(b.podTrack), L(b.podZoom)], label: 'Pod track / designate, zoom' },
        { keys: [L(b.laser), L(m.podPolarity)], label: 'Laser (hold), white/black-hot' },
        { keys: [L(b.radarMode)], label: 'Radar mode' },
        { keys: [L(m.radarRangeDown), L(m.radarRangeUp)], label: 'Radar range' },
      ],
    },
    {
      title: 'Aircraft',
      rows: [
        { keys: [L(b.gearToggle)], label: 'Landing gear' },
        { keys: [L(b.airbrakeToggle)], label: 'Airbrake and wheel brakes' },
        { keys: [L(b.jettisonTanks)], label: 'Drop tanks' },
        { keys: [L(b.flapsUp), L(b.flapsDown)], label: 'Flaps up / down one step (C-17; − and + also work)' },
        { keys: [L(b.thrustReverse), L(b.rampToggle)], label: 'Reverse thrust (hold), cargo ramp (C-17)' },
        { keys: [L(b.service)], label: 'Refuel and rearm (stopped on a stand)' },
        { keys: [L(m.taxiGuide)], label: 'Taxi guidance' },
        { keys: [L(m.lightsCycle)], label: 'Lights: off, nav, strobes, landing, formation' },
      ],
    },
    {
      title: 'Autopilot',
      rows: [
        { keys: [L(m.apToggle)], label: 'Autopilot on / off' },
        { keys: [L(m.atToggle)], label: 'Autothrottle' },
        { keys: [L(m.apHdgDown), L(m.apHdgUp)], label: 'Heading' },
        { keys: [L(m.apAltDown), L(m.apAltUp)], label: 'Altitude' },
        { keys: [L(m.apVsDown), L(m.apVsUp)], label: 'Climb rate' },
        { keys: [L(m.apSpdDown), L(m.apSpdUp)], label: 'Speed' },
      ],
    },
    {
      title: 'View',
      rows: [
        { keys: [L(m.cameraCycle)], label: 'Change camera: chase, cockpit, HUD only, orbit, fly-by' },
        { keys: ['Drag', 'Scroll'], label: 'Look around, zoom (speeds, invert and the chase re-centre: Settings -> Controls)' },
        { keys: ['←', '↑', '↓', '→'], label: 'Look around' },
      ],
    },
    {
      title: 'Cockpit',
      rows: [
        { keys: ['Click'], label: 'Press a switch, button or lever (point at one to see what it is)' },
        { keys: ['Middle click'], label: 'Look ahead again (or double-click)' },
        { keys: ['UFCP'], label: 'Pick HDG/ALT/SPD/V/S, type a value, ENT: sets the autopilot' },
        { keys: ['MFD'], label: 'Top and bottom buttons pick the page; side buttons do what they say' },
      ],
    },
    {
      title: 'Menus',
      rows: [
        { keys: ['Esc'], label: 'Pause' },
        { keys: ['F1'], label: 'This screen (in flight)' },
      ],
    },
  ];
}

/** Controls, over whatever screen is showing (main menu or pause); Back returns to it. */
function showControlsOverlay(): void {
  const handle = createControlsScreen(uiRoot, controlGroups(), { onBack: () => handle.destroy() });
  closeOverlay = () => handle.destroy();
}

/** Mouse flying from the settings, into the live key map (saved with it). */
function applyMouseSettings(enabled: boolean, sensitivity: number, invert: boolean): void {
  const mouse = inputSystem.inputMap.data.mouse;
  mouse.enabled = enabled;
  mouse.sensitivityPerPx = DEFAULT_INPUT_MAP_DATA.mouse.sensitivityPerPx * sensitivity;
  mouse.invertPitch = invert;
  inputSystem.saveInputMap();
}

/** A preset or custom fit onto the mission's player start (no choice = the mission's own fit). */
function withLoadout(m: Mission, sel: LoadoutSelection): Mission {
  const fuel = sel.fuelFrac !== undefined && sel.fuelFrac < 1 ? { fuelFrac: sel.fuelFrac } : {};
  if (!sel.fit && !sel.presetId) return { ...m, playerStart: { ...m.playerStart, ...fuel } };
  const { loadout: _l, loadoutId: _id, ...rest } = m.playerStart;
  void _l;
  void _id;
  const playerStart = { ...rest, ...(sel.fit ? { loadout: sel.fit } : sel.presetId ? { loadoutId: sel.presetId } : {}), ...fuel };
  return { ...m, playerStart };
}

/** The cinematic intros are on (Settings -> Gameplay; the dev ?briefing= plays one regardless). */
function missionIntrosOn(): boolean {
  return loadPersistedSettings()?.missionIntros ?? true;
}

/**
 * `intro`: started from the Missions screen, so a campaign mission plays its war-room intro while it
 * loads (not on Restart, Fly again or Continue).
 */
function launchFlight(flight: Flight, opts: { intro?: boolean; introHoldSec?: number } = {}): void {
  currentFlight = flight;
  // Dogfight now has its own place on the menu: Continue keeps the last flight the player set up.
  if (!(flight.kind === 'mission' && (flight.id === DOGFIGHT.id || flight.id === FRIEND_DUEL.id))) saveJson(STORAGE.lastFlight, flight);
  pendingIntro = undefined;
  stopBriefingIntro();
  if (flight.kind === 'mission' && opts.intro && campaignOf(flight.id)) {
    const script = briefingFor(flight.id);
    if (script && (missionIntrosOn() || opts.introHoldSec !== undefined || devBriefing)) pendingIntro = { script, ...(opts.introHoldSec !== undefined ? { holdSec: opts.introHoldSec } : {}) };
  }
  if (flight.kind === 'free') {
    const s = flight.setup;
    weatherMode = s.weather;
    timeOfDayH = s.timeOfDayH;
    renderer.setTimeOfDay(timeOfDayH);
    launchMission(s.aircraftId === 'c-17' ? withTransportLoad(freeFlightMission(s.baseId, s.start, s.aircraftId), s.transport ?? DEFAULT_TRANSPORT_LOAD) : withLoadout(freeFlightMission(s.baseId, s.start, s.aircraftId), s.loadout), { title: flightTitle(flight), airStart: s.start === 'air' });
    return;
  }
  const base = flight.id === FRIEND_DUEL.id ? friendDuelMission(duel?.side ?? 0) : resolveBuiltinMission(flight.id);
  const lesson = trainingEntry(flight.id);
  const own = missionEntry(flight.id);
  weatherMode = lesson?.weather ?? own?.weather ?? 'clear';
  timeOfDayH = DEV_TOD_H ?? lesson?.timeOfDayH ?? own?.timeOfDayH ?? 10.5;
  renderer.setTimeOfDay(timeOfDayH);
  if (own?.transport) {
    // A transport mission flies its own aircraft, load, wind and sky.
    const load = flight.transport ?? own.transport;
    launchMission(withTransportLoad(base, load), { title: flightTitle(flight), airStart: !!base.playerStart.pos, ownWeather: true, throttle: 0.85 });
    return;
  }
  if (lesson) {
    // Flight School flies the lesson's own jet and drones as written.
    launchMission(base, { title: flightTitle(flight), airStart: !!base.playerStart.pos, ownWeather: true, ...(lesson.startThrottle !== undefined ? { throttle: lesson.startThrottle } : {}) });
    return;
  }
  const mission: Mission = { ...base, aiFlights: base.aiFlights.map((f) => ({ ...f, difficulty: flight.difficulty })) };
  launchMission(withLoadout(mission, flight.loadout), { title: flightTitle(flight), airStart: false });
}

// Previously main.ts passed `keyBindings: []` and no-op rebind callbacks here, so the settings
// screen always showed '—' for every action (throttle genuinely worked — it just had no way to
// be seen) and "Rebind" silently did nothing. See
// src/core/inputBindingsAdapter.ts's header for the full module-09/module-11 naming-mismatch
// story this wiring has to bridge, including the one keyboard-axis-capture limitation it
// inherits (and refuses to silently mis-apply) from module 09.
//
// REBIND_TIMEOUT_MS below must match settings.ts's own (private) REBIND_TIMEOUT_MS: that module
// reverts a row's "press any key…" display after 5s but has no way to tell US a capture timed
// out (its timeout is purely visual), so this file runs its own matching timer to cancel the
// REAL pending capture on inputSystem — without this, a capture nobody completed would leave
// PlayerInputSystem stuck skipping normal input assembly (see startRebind's doc comment: while a
// rebind is pending, update() only runs capture logic) even after the player leaves Settings.
const SETTINGS_REBIND_TIMEOUT_MS = 5000;
let settingsRebindTimeoutHandle: ReturnType<typeof setTimeout> | undefined;
let settingsRebindUnsubscribe: (() => void) | undefined;
let settingsPendingAction: BindableAction | undefined;

function clearSettingsRebindTimeout(): void {
  if (settingsRebindTimeoutHandle !== undefined) {
    clearTimeout(settingsRebindTimeoutHandle);
    settingsRebindTimeoutHandle = undefined;
  }
}

/** Cancels any in-flight rebind capture and drops the subscription. Safe to call when nothing is pending. */
function closeSettingsRebindState(): void {
  clearSettingsRebindTimeout();
  settingsPendingAction = undefined;
  if (inputSystem && inputSystem.isRebinding()) inputSystem.cancelRebind();
  settingsRebindUnsubscribe?.();
  settingsRebindUnsubscribe = undefined;
}

function showSettingsOverlay(): void {
  const persisted = loadPersistedSettings();
  const mouse = inputSystem?.inputMap.data.mouse;
  const initial: SettingsState = {
    qualityOverride: (persisted?.qualityTierOverride ?? 'auto') as QualityTier | 'auto',
    detectedTier: persisted?.cachedAutoTier ?? currentQualityTier,
    keyBindings: inputSystem ? buildKeyBindingsFromInputMap(inputSystem.inputMap.data) : [],
    mouseSensitivityMultiplier: persisted?.mouseSensitivity ?? 1,
    invertPitch: mouse?.invertPitch ?? false,
    mouseEnabled: mouse?.enabled ?? false,
    speedUnit: currentSpeedUnit,
    alphaLimiterEnabled: inputSystem ? !inputSystem.isAlphaLimiterDisabled() : true,
    hintsEnabled: persisted?.hintsEnabled ?? true,
    actionBar: actionBarEnabled,
    aimingHelp: persisted?.aimingHelp ?? AimingHelp.Cues,
    centreHudOutside,
    missionIntros: persisted?.missionIntros ?? true,
    controlRates: inputSystem ? inputSystem.getControlRates() : { pitch: 1, roll: 1, yaw: 1 },
    audio: persisted?.audio ?? { ...DEFAULT_AUDIO_VOLUMES },
    camera: { ...cameraSettings },
  };
  const handle: SettingsScreenHandle = createSettingsScreen(uiRoot, initial, {
    onChange: (next) => {
      savePersistedSettings({
        qualityTierOverride: next.qualityOverride,
        version: 1,
        speedUnit: next.speedUnit,
        alphaLimiterEnabled: next.alphaLimiterEnabled,
        mouseSensitivity: next.mouseSensitivityMultiplier,
        hintsEnabled: next.hintsEnabled ?? true,
        actionBar: next.actionBar ?? true,
        aimingHelp: next.aimingHelp ?? AimingHelp.Cues,
        centreHudOutside: next.centreHudOutside ?? true,
        missionIntros: next.missionIntros ?? true,
        ...(next.controlRates ? { controlRates: next.controlRates } : {}),
        ...(next.audio ? { audio: next.audio } : {}),
        ...(next.camera ? { camera: next.camera } : {}),
      });
      const tier = next.qualityOverride === 'auto' ? (loadPersistedSettings()?.cachedAutoTier ?? currentQualityTier) : next.qualityOverride;
      if (tier !== currentQualityTier) {
        currentQualityTier = tier;
        renderer?.setQualityTier(currentQualityTier);
        hud?.setQualityTier(currentQualityTier);
      }
      currentSpeedUnit = next.speedUnit;
      hud?.setSpeedUnit(currentSpeedUnit);
      pushCockpitAux();
      pushWeaponKeys();
      inputSystem?.setAlphaLimiterDisabled(!next.alphaLimiterEnabled);
      if (inputSystem) applyMouseSettings(next.mouseEnabled ?? false, next.mouseSensitivityMultiplier, next.invertPitch);
      hintsEnabled = next.hintsEnabled ?? true;
      actionBarEnabled = next.actionBar ?? true;
      applyAimingHelp(next.aimingHelp ?? AimingHelp.Cues);
      centreHudOutside = next.centreHudOutside ?? true;
      applyCentreHud();
      applyAudioVolumes(next.audio ?? DEFAULT_AUDIO_VOLUMES);
      applyCameraSettings(next.camera ?? DEFAULT_CAMERA_SETTINGS);
      if (next.controlRates) inputSystem?.setControlRates(next.controlRates);
    },
    onRebindStart: (action) => {
      if (!inputSystem) return;
      closeSettingsRebindState();
      if (isAxisRebindMiscapturePositive(action)) {
        // Refuse rather than mis-rebind: module 09's keyboard axis capture always writes the
        // NEGATIVE key of the pair (see inputBindingsAdapter.ts), so rebinding e.g. "throttleUp"
        // would silently overwrite "throttleDown"'s key instead. settings.ts's own 5s
        // capture-timeout reverts the row's "press any key…" display on its own since we never
        // start a real capture for it.
        return;
      }
      settingsPendingAction = action;
      const target = targetForBindableAction(action);
      inputSystem.startRebind(target.rebindAction, RebindDeviceKind.Keyboard);
      settingsRebindTimeoutHandle = setTimeout(() => {
        settingsRebindTimeoutHandle = undefined;
        inputSystem.cancelRebind();
      }, SETTINGS_REBIND_TIMEOUT_MS);
    },
    onResetDefaults: () => {
      closeSettingsRebindState();
      if (!inputSystem) return;
      const mouseNow = { ...inputSystem.inputMap.data.mouse };
      inputSystem.resetInputMapToDefaults();
      // "Reset keys" resets the keys; the mouse choices stay.
      applyMouseSettings(mouseNow.enabled, loadPersistedSettings()?.mouseSensitivity ?? 1, mouseNow.invertPitch ?? false);
      handle.destroy();
      showSettingsOverlay(); // simplest correct refresh: rebuild the whole screen from the now-reset live data
    },
    onBack: () => {
      closeSettingsRebindState();
      handle.destroy();
    },
  });

  closeOverlay = () => {
    closeSettingsRebindState();
    handle.destroy();
  };
  if (inputSystem) {
    settingsRebindUnsubscribe = inputSystem.onRebindComplete((result) => {
      clearSettingsRebindTimeout();
      const action = settingsPendingAction;
      settingsPendingAction = undefined;
      if (result.cancelled || result.binding === undefined || action === undefined) return;
      // Keyboard-only UI: onRebindStart above only ever requests RebindDeviceKind.Keyboard, so
      // `binding` here is always a KeyboardCode string, never a GamepadButtonBinding/AxisBinding.
      handle.setCapturedKey(action, String(result.binding));
    });
  }
}

/** Dogfight now, not started yet: select a missile and the bandit at Start (resumeFlight). */
let armDogfight = false;

function resumeFlight(): void {
  destroyCurrentScreen();
  appState = 'gameplay';
  if (armDogfight) {
    // The fight starts with a missile selected and the bandit designated (the gun always fires on its own key).
    armDogfight = false;
    cockpitPulse.cycleWeapon = 2;
    cockpitPulse.cycleTarget = 2;
  }
  simWorker.postMessage({ type: 'command', command: { kind: 'pause', paused: false } } satisfies SimCommandMessage);
}

function showPauseMenu(): void {
  if (appState !== 'gameplay') return;
  destroyCurrentScreen();
  appState = 'paused';
  if (duel) {
    // The friend fights on: let go of the stick and the triggers, and keep flying.
    Object.assign(pilotInputsScratch, { pitch: 0, roll: 0, yaw: 0, trigger: false, launch: false, cycleWeapon: false, cycleTarget: false, dispenseFlare: false, dispenseChaff: false });
    simWorker.postMessage({ type: 'input', entityId: playerEntityId, inputs: pilotInputsScratch } as const);
  } else simWorker.postMessage({ type: 'command', command: { kind: 'pause', paused: true } } satisfies SimCommandMessage);
  const fb = feedbackUrl({ screen: 'pause', ...(currentMission ? { missionId: currentMission.id } : {}), quality: currentQualityTier });
  currentScreen = createPauseMenu(
    uiRoot,
    {
      onResume: resumeFlight,
      onRestart: () => {
        if (currentFlight) launchFlight(currentFlight);
        else if (currentMission) launchMission(currentMission, { title: currentMission.name, airStart: false });
      },
      onQuitToMenu: showMainMenu,
      onOpenSettings: showSettingsOverlay,
      onControls: showControlsOverlay,
    },
    { ...(duel ? { live: true } : {}), ...(currentFlight ? { subtitle: flightTitle(currentFlight) } : {}), ...(fb ? { feedbackUrl: fb } : {}) }
  );
}

/** A ground target's name for messages: the unit type's, or the structure kind in words. */
function groundTargetName(typeId: string): string {
  return GROUND_UNIT_TYPES[typeId]?.name ?? typeId.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());
}

function showDebrief(ended: MissionEndedEvent): void {
  destroyCurrentScreen();
  appState = 'debrief';
  simWorker.postMessage({ type: 'command', command: { kind: 'pause', paused: true } } satisfies SimCommandMessage);
  const stats: DebriefStats = {
    missionId: currentMission?.id ?? '',
    outcome: ended.outcome === 'success' ? MissionOutcome.Success : ended.outcome === 'failure' ? MissionOutcome.Failure : MissionOutcome.Aborted,
    durationSec: Math.max(0, latestSimTimeSec - sessionStartSimTimeSec),
    kills: statKills,
    groundKills: statGroundKills,
    deaths: statDeaths,
    shotsFiredGun: statShotsFiredGun,
    shotsHitGun: statShotsHitGun,
    missilesFired: statMissilesFired,
    missilesHit: statMissilesHit,
    objectivesCompleted: ended.objectivesCompleted,
    objectivesTotal: ended.objectivesTotal,
  };
  const flight = currentFlight;
  const entry = flight?.kind === 'mission' ? missionEntry(flight.id) : undefined;
  const lesson = flight?.kind === 'mission' ? trainingEntry(flight.id) : undefined;
  let newBest = false;
  if (lesson && stats.outcome === MissionOutcome.Success) {
    const progress = savedProgress();
    const prev = progress[lesson.id];
    newBest = prev?.bestSec === undefined || stats.durationSec < prev.bestSec;
    progress[lesson.id] = { completed: true, bestSec: newBest ? stats.durationSec : prev!.bestSec! };
    saveJson(STORAGE.progress, progress);
  }
  if (entry && !duel && stats.outcome === MissionOutcome.Success) {
    const progress = savedProgress();
    const prev = progress[entry.id];
    newBest = prev?.bestSec === undefined || stats.durationSec < prev.bestSec;
    progress[entry.id] = { completed: true, bestSec: newBest ? stats.durationSec : prev!.bestSec! };
    saveJson(STORAGE.progress, progress);
  }
  // After a lesson: the next lesson, and after the last one the first mission.
  const nextLesson = lesson ? TRAINING[TRAINING.indexOf(lesson) + 1] : undefined;
  const nextEntry = duel ? undefined : entry ? playableMissions()[playableMissions().findIndex((m) => m.id === entry.id) + 1] : lesson && !nextLesson ? playableMissions()[0] : undefined;
  // After a won dogfight: the next pilot up, and after the ace the first mission.
  const nextLevel = entry?.id === DOGFIGHT.id && flight?.kind === 'mission' ? DOGFIGHT_LEVELS[DOGFIGHT_LEVELS.indexOf(flight.difficulty) + 1] : undefined;
  const fb = feedbackUrl({ screen: 'debrief', missionId: stats.missionId, quality: currentQualityTier });
  const scriptResults = missionScript?.results?.();
  const fight = duelFight;
  duelFight = undefined;
  if (duel) duelNote = document.createElement('p');
  currentScreen = createDebriefScreen(
    uiRoot,
    stats,
    {
      onReplay: () => {
        if (duel) {
          duel.askRematch();
          startDuelRound();
        } else if (flight) launchFlight(flight);
        else if (currentMission) launchMission(currentMission, { title: currentMission.name, airStart: false });
      },
      onMissionSelect: lesson ? showTraining : showMissions,
      onMainMenu: showMainMenu,
      ...(nextLesson && stats.outcome === MissionOutcome.Success
        ? { onNext: () => showLessonBriefing(nextLesson.id) }
        : nextLevel && stats.outcome === MissionOutcome.Success
          ? { onNext: () => startDogfight(nextLevel) }
          : nextEntry && stats.outcome === MissionOutcome.Success
            ? { onNext: () => showBriefing(nextEntry.id) }
            : {}),
    },
    {
      ...(flight ? { title: flightTitle(flight) } : {}),
      freeFlight: flight?.kind === 'free',
      ...(nextLevel ? { nextLabel: `Fight ${nextLevel === 'ace' ? 'an ace' : `a ${nextLevel}`}` } : {}),
      newBest,
      ...(duel && fight && duelNote ? { headline: fight.meDown ? (fight.friendDown ? 'A draw: both down' : 'Your friend got you') : 'You won', replayLabel: 'Rematch', hideMissions: true, note: duelNote } : {}),
      ...(entry ? { objectiveText: entry.objective } : lesson ? { objectiveText: lesson.blurb } : {}),
      ...(fb ? { feedbackUrl: fb } : {}),
      ...(scriptResults ? { results: scriptResults } : {}),
    }
  );
}

// -----------------------------------------------------------------------------
// Worker + renderer + input construction (10-core-worker.md section 4.10.3).
// -----------------------------------------------------------------------------

async function initWorkersAndRenderer(qualityTier: QualityTier): Promise<void> {
  renderer = createSceneRenderer(renderCanvas, qualityTier);
  hud = createHudRenderer(hudCanvas, qualityTier);
  inputSystem = createPlayerInputSystem({ window, touchOverlayContainer: uiRoot });
  pushWeaponKeys();

  // Debug-only control-surface overlay toggle (F9 — not part of the rebindable BindableAction
  // set, deliberately: this is an FCS dev/debug aid, not a gameplay control, so it bypasses
  // src/input's whole rebind system rather than adding a permanent player-facing binding for it.
  // See src/hud/controlSurfaceDebug.ts.
  let debugSurfacesOn = false;
  window.addEventListener('keydown', (e: KeyboardEvent) => {
    if (e.code !== 'F9') return;
    debugSurfacesOn = !debugSurfacesOn;
    hud.setDebugSurfacesEnabled(debugSurfacesOn);
  });
  renderer.registerAircraftModel(tejasDefinition.wireframe);
  renderer.setSunDirection({ x: 0.4, y: 0.7, z: -0.3 });
  renderer.setTimeOfDay(timeOfDayH);
  renderer.setWeather(weatherMode, newWeatherSeed());

  // Single terrain-worker message router for the whole session. `chunkManager`
  // is reassigned per mission load (launchMission, below) but this handler
  // always reads the CURRENT value, so it needs wiring only once.
  terrainWorker.onmessage = (e: MessageEvent<TerrainToMainMessage | TerrainToMainMessageExt>): void => {
    if (e.data.type === 'terrainReady') {
      terrainReady = true;
      renderer.setSettlements(e.data.settlements ?? null);
      for (const m of pendingTerrainMsgs.splice(0)) terrainWorker.postMessage(m);
      // Deliberately no `return` here (see this file's own git history for the bug this fixes):
      // this branch used to swallow the terrainReady message entirely, so ChunkManager's own
      // internal `ready` flag (set only inside its handleTerrainWorkerMessage, which gates its
      // trySendRequests -- see src/terrain/chunkManager.ts) NEVER got set. That meant
      // ChunkManager never sent a single requestChunk message, for the entire life of the
      // session, no matter how long you waited -- terrain simply never streamed in. This queue
      // (terrainReady/pendingTerrainMsgs) and ChunkManager's own readiness gate were two
      // independently-built mechanisms for the same handshake that were never actually
      // connected. Falling through here lets ChunkManager also learn the worker is ready.
    }
    chunkManager?.handleTerrainWorkerMessage(e.data);
  };

  simWorker.onmessage = (e: MessageEvent<SimToMainMessage>): void => {
    const msg = e.data;
    if (msg.type === 'ready') return;
    if (msg.type === 'duel') {
      if (duelFight) duel?.sendState(msg.msg);
      return;
    }
    if (msg.type === 'snapshot') {
      const view = new Float64Array((msg as SimSnapshotMessage).buffer);
      const header = readSnapshotHeader(view);
      latestSimTimeSec = header.simTimeSec;
      if (header.playerIndex >= 0) {
        const ev = readSnapshotEntity(view, header.playerIndex, entityViewScratch);
        if (playerEntityId === NO_ENTITY_ID) playerEntityId = ev.id;
        lastPlayer.x = ev.pos.x;
        lastPlayer.y = ev.pos.y;
        lastPlayer.z = ev.pos.z;
        lastPlayer.speedMps = Math.hypot(ev.vel.x, ev.vel.y, ev.vel.z);
        lastPlayer.onGround = (ev.flags & EntityFlag.OnGround) !== 0;
        lastPlayer.valid = true;
        lastPlayerGearCmd = (ev.flags & EntityFlag.GearDownCommanded) !== 0;
        lastPlayerAirbrake = (ev.flags & EntityFlag.AirbrakeOut) !== 0;
      }
      // A completed ground service re-arms: reset the HUD's locally counted ammunition.
      const service = view[HUD_BLOCK_START + SnapshotHud.SERVICE_STATE] ?? 0;
      const serviceWas = lastServiceState;
      lastServiceState = service;
      // The autothrottle drives the throttle lever (so taking over, or disengaging, never jumps).
      if (((view[HUD_BLOCK_START + SnapshotHud.AP_FLAGS] ?? 0) & AutopilotFlag.Autothrottle) !== 0) inputSystem?.setThrottle(view[HUD_BLOCK_START + SnapshotHud.AP_THROTTLE] ?? 0);
      if (service === ServiceStateCode.Complete && serviceWas !== ServiceStateCode.Complete && appState === 'gameplay') flightOverlay?.message('Refuelled and rearmed');
      renderer.ingestSnapshot(view);
      hud.ingestSnapshot(view);
      if (appState === 'gameplay') {
        releaseTone.update(view[HUD_BLOCK_START + HUD_EXT_BASE + SnapshotHudExt.AG_CUE] ?? 0, view[HUD_BLOCK_START + SnapshotHud.AG_TIME_SEC] ?? 0);
        updateFlightAudio(view, header.playerIndex >= 0 ? entityViewScratch : null, header.simTimeSec, header.playerIndex);
      }
      if (missionScript && appState === 'gameplay') tickMissionScript(view, header.entityCount, header.playerIndex, header.simTimeSec);
      updateFlightOverlay(view);
      simWorker.postMessage({ type: 'releaseBuffer', buffer: (msg as SimSnapshotMessage).buffer } satisfies SimReleaseBufferMessage, [(msg as SimSnapshotMessage).buffer]);
      return;
    }
    if (msg.type === 'events') {
      const eventsMsg = msg as SimEventsMessage;
      renderer.ingestEvents(eventsMsg.events);
      for (const ev of eventsMsg.events) {
        if (duelFight && ev.type === 'crash') {
          if (ev.entityId === playerEntityId) duelFight.meDown = true;
          else duelFight.friendDown = true;
        }
        if (appState === 'gameplay') ambience.event(ev, playerEntityId, lastPlayer);
        missionScript?.event(ev, playerEntityId);
        if (ev.type === 'missileLaunch' && ev.pos && ev.shooterId !== playerEntityId) revealThreatAt(ev.pos);
        // The debrief's shots and hits are the player's own.
        if (ev.type === 'gunFire') {
          if (ev.shooterId === playerEntityId) statShotsFiredGun += 1;
        }
        else if (ev.type === 'missileLaunch') {
          const missile = ev.weapon !== 'bomb' && ev.weapon !== 'rocket' && ev.weapon !== 'guided_bomb';
          if (missile && ev.shooterId === playerEntityId) statMissilesFired += 1;
          if (ev.shooterId === playerEntityId) {
            if (missile) playerMissilesFired += 1;
            if (ev.weapon !== 'rocket') flightOverlay?.message(missile ? 'Missile away' : 'Bomb away');
          }
        }
        else if (ev.type === 'hit') {
          if (ev.sourceId !== playerEntityId) continue;
          if (ev.weapon === 'gun') statShotsHitGun += 1;
          else statMissilesHit += 1;
        } else if (ev.type === 'kill') {
          if (ev.sourceId === playerEntityId) {
            statKills += 1;
            flightOverlay?.message('Target destroyed');
          }
          if (ev.targetId === playerEntityId) statDeaths += 1;
        } else if (ev.type === 'runwayClosed') {
          flightOverlay?.message(`Runway ${ev.runwayName} closed`);
        } else if (ev.type === 'groundKill') {
          if (ev.sourceId === playerEntityId && ev.team !== 0) {
            statGroundKills += 1;
            flightOverlay?.message(`${groundTargetName(ev.typeId)} destroyed`);
          }
        }
      }
      if (missionScript) radioPlayer.say(missionScript.drain());
      const missionEnded = eventsMsg.events.find((x): x is MissionEndedEvent => x.type === 'missionEnded');
      if (missionEnded) {
        // A scripted mission's closing call plays before the debrief.
        const hold = duelFight ? DUEL_RESULT_HOLD_MS / 1000 : missionScript && missionEnded.outcome === 'success' ? missionScript.outroSec : 0;
        if (hold > 0) {
          if (!debriefTimer) {
            const mission = currentMission;
            debriefTimer = setTimeout(() => {
              debriefTimer = undefined;
              if (currentMission === mission && (appState === 'gameplay' || appState === 'paused')) showDebrief(missionEnded);
            }, hold * 1000);
          }
        } else showDebrief(missionEnded);
      }
    }
  };
}

// -----------------------------------------------------------------------------
// Per-mission terrain/navdb wiring (main thread's OWN copy — mirrors
// src/core/wireDependencies.ts's cast-from-Mission.world approach, since the
// sim worker's HeightSampler/AirportNavDb instances cannot cross the
// postMessage boundary — see 00-architecture.md section 7).
//
// `sendToTerrainWorker` queues everything except `terrainInit` until the
// worker confirms readiness (00-architecture.md section 5's handshake); a
// mission switch resets `terrainReady` so the SAME gate applies again for
// the new mission's own `terrainInit`, not just the session's first one.
// -----------------------------------------------------------------------------

let terrainReady = false;
const pendingTerrainMsgs: (MainToTerrainMessage | MainToTerrainMessageExt)[] = [];

function sendToTerrainWorker(msg: MainToTerrainMessage | MainToTerrainMessageExt): void {
  if (!terrainReady && msg.type !== 'terrainInit') {
    pendingTerrainMsgs.push(msg);
    return;
  }
  terrainWorker.postMessage(msg);
}

/**
 * Each airbase's aids and terrain mask: pure functions of its layout, but ~0.1-0.25 s each on a slow
 * PC, so they are kept (a flight from the base the menu's cinematic shows reuses them) and the menu
 * builds them a piece at a time (prepareAirfields) rather than in one long freeze.
 */
const aidsCache = new WeakMap<AirportLayout, AirfieldAids>();
const maskCache = new WeakMap<AirportLayout, AirfieldMask>();
function airfieldAidsFor(a: AirportLayout): AirfieldAids {
  let v = aidsCache.get(a);
  if (!v) aidsCache.set(a, (v = buildAirfieldAids(a)));
  return v;
}
function airfieldMaskFor(a: AirportLayout): AirfieldMask {
  let v = maskCache.get(a);
  if (!v) maskCache.set(a, (v = buildAirfieldMask(a)));
  return v;
}
/** Builds the airbases' aids and masks not built yet, yielding to the page between each. */
async function prepareAirfields(layouts: readonly AirportLayout[]): Promise<void> {
  const yieldNow = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));
  for (const a of layouts) {
    if (!aidsCache.has(a)) {
      airfieldAidsFor(a);
      await yieldNow();
    }
    if (!maskCache.has(a)) {
      airfieldMaskFor(a);
      await yieldNow();
    }
  }
}

/** The theatre look for the renderer: ground style and water from the terrain, runways from the layouts. */
function buildSceneEnvironment(terrainParams: TerrainParams, airportLayouts: readonly AirportLayout[], wind: { x: number; z: number } = { x: 0, z: 0 }): SceneEnvironment {
  const aids = airportLayouts.map(airfieldAidsFor);
  // Windsocks stream downwind (limp towards the south in calm air); floodlight masts at the aprons.
  const downwind = Math.hypot(wind.x, wind.z) > 0.2 ? Math.atan2(wind.x, -wind.z) : Math.PI;
  const aidStructures = aids.flatMap((a, i) => [
    ...a.windsocks.map(([x, z]) => ({ kind: 'windsock', worldX: x, worldY: a.groundY, worldZ: z, headingRad: downwind, widthM: 2, lengthM: 6, heightM: 7, side: airportLayouts[i]!.side ?? 'neutral' })),
    ...a.floodlights.map(([x, z]) => ({ kind: 'light_mast', worldX: x, worldY: a.groundY, worldZ: z, headingRad: 0, widthM: 2.4, lengthM: 2.4, heightM: 21, side: airportLayouts[i]!.side ?? 'neutral' })),
  ]);
  const runways: SceneEnvironment['runways'][number][] = [];
  for (const layout of airportLayouts) {
    for (const r of layout.runways) {
      // Each physical runway appears twice (once per direction); keep the lower designator only.
      if (r.reciprocalId !== undefined && r.reciprocalId < r.id) continue;
      runways.push({
        centerX: r.thresholdWorldX + (Math.sin(r.headingRad) * r.lengthM) / 2,
        centerZ: r.thresholdWorldZ - (Math.cos(r.headingRad) * r.lengthM) / 2,
        headingRad: r.headingRad,
        lengthM: r.lengthM,
        widthM: r.widthM,
        ...(isUnpaved(r.surface) ? { unpaved: true } : {}),
      });
    }
  }
  const coast = buildCoastProfile(terrainParams);
  let estuaries: SceneEnvironment['estuaries'];
  if (terrainParams.shape?.kind === 'coast' && terrainParams.shape.estuaries.length > 0) {
    const packed = new Float32Array(terrainParams.shape.estuaries.length * ESTUARY_FLOATS);
    terrainParams.shape.estuaries.forEach((e, i) => packEstuary(e, i, terrainParams.seed, packed, i * ESTUARY_FLOATS));
    estuaries = { packed: Array.from(packed), count: terrainParams.shape.estuaries.length };
  }
  let rivers: SceneEnvironment['rivers'];
  if (terrainParams.shape?.kind === 'plains' && terrainParams.shape.rivers.length > 0) {
    const packed = new Float32Array(terrainParams.shape.rivers.length * RIVER_FLOATS);
    terrainParams.shape.rivers.forEach((r, i) => packRiver(r, i, terrainParams.seed, packed, i * RIVER_FLOATS));
    rivers = { packed: Array.from(packed), count: terrainParams.shape.rivers.length };
  }
  // Cumulus layer heights per theatre; how much cloud there is comes from the weather (skyState.ts).
  const clouds =
    terrainParams.surfaceStyle === 'farmland'
      ? { coverage: 0.22, baseM: 1700, topM: 2300, seed: terrainParams.seed }
      : terrainParams.surfaceStyle === 'coastal'
        ? { coverage: 0.09, baseM: 1200, topM: 1700, seed: terrainParams.seed }
        : terrainParams.surfaceStyle === 'alpine'
          ? // Build-ups over the ranges, based well above the 4-5 km plateau.
            { coverage: 0.12, baseM: 6100, topM: 7300, seed: terrainParams.seed }
          : undefined;
  // Mountain lakes and the dry/wet regions (the Himalaya).
  const alpine = terrainParams.shape?.kind === 'himalaya' ? buildAlpineEnvironment() : undefined;
  return {
    surfaceStyle: terrainParams.surfaceStyle ?? 'default',
    groundLevelM:
      terrainParams.shape?.kind === 'plains'
        ? terrainParams.shape.baseElevationM
        : terrainParams.shape?.kind === 'himalaya'
          ? 4000 // the plateau; kept under the camera in the valleys (farGround.ts)
          : (terrainParams.waterLevelM ?? 0) + 20,
    ...(alpine ? { alpine } : {}),
    ...(clouds ? { clouds } : {}),
    ...(rivers ? { rivers } : {}),
    ...(estuaries ? { estuaries } : {}),
    ...(coast ? { coast } : {}),
    ...(terrainParams.waterLevelM !== undefined ? { waterLevelM: terrainParams.waterLevelM } : {}),
    pavement: buildPavementGeometry(airportLayouts),
    airfieldMasks: airportLayouts.map(airfieldMaskFor),
    structures: [
      ...airportLayouts.flatMap((a) =>
        (a.structures ?? []).map((s) => ({ kind: s.kind, worldX: s.worldX, worldY: a.elevationM, worldZ: s.worldZ, headingRad: s.headingRad, widthM: s.widthM, lengthM: s.lengthM, heightM: s.heightM, side: a.side ?? 'neutral', targetId: `${a.id}:${s.id}` }))
      ),
      ...aidStructures,
    ],
    airfieldAids: aids,
    runways,
  };
}

/**
 * Dev aid: `?start=x,y,z,headingDeg,speedMps` spawns the player airborne there instead of on the
 * runway (for checking scenery anywhere on a map). Only acts when the parameter is present. With it,
 * `&jet=<aircraft id>` (e.g. jf-17) flies another type (to see its 3D model from outside).
 */
function applyDevStart(mission: Mission): Mission {
  const params = new URLSearchParams(location.search);
  const raw = params.get('start');
  if (!raw) {
    // `&jet=` alone (e.g. ?mission=himalaya-free&jet=c-17): the mission's own start, another type
    // (its loadout belongs to the mission's type, so the new type gets its default).
    const jet = params.get('jet');
    if (!jet || !getAircraftDefinition(jet)) return mission;
    const { loadout: _l, loadoutId: _i, ...start } = mission.playerStart;
    return { ...mission, playerStart: { ...start, aircraftId: jet } };
  }
  const v = raw.split(',').map(Number);
  if (v.length < 3 || v.some((n) => !Number.isFinite(n))) return mission;
  const jet = params.get('jet');
  const aircraftId = jet && getAircraftDefinition(jet) ? jet : mission.playerStart.aircraftId;
  // Transport dev options: &cargo=<kg>, &fuel=<0..1>, &engineOut=1,4 (engine numbers, 1 = left
  // outboard), &isa=<K> (hot or cold day, ISA deviation).
  const num = (k: string): number | undefined => {
    const s = params.get(k);
    const n = s === null ? NaN : Number(s);
    return Number.isFinite(n) ? n : undefined;
  };
  const cargoKg = num('cargo') ?? mission.playerStart.cargoKg;
  const fuelFrac = num('fuel') ?? mission.playerStart.fuelFrac;
  const engineOut = params.get('engineOut');
  const failedEngines = engineOut
    ? engineOut.split(',').map((s) => Number(s) - 1).filter((i) => Number.isInteger(i) && i >= 0)
    : mission.playerStart.failedEngines;
  const isaK = num('isa');
  return {
    ...mission,
    ...(isaK !== undefined ? { weather: { ...mission.weather, isaDeviationK: isaK } } : {}),
    playerStart: {
      ...(aircraftId ? { aircraftId } : {}),
      ...(mission.playerStart.loadoutId ? { loadoutId: mission.playerStart.loadoutId } : {}),
      ...(mission.playerStart.loadout ? { loadout: mission.playerStart.loadout } : {}),
      ...(fuelFrac !== undefined ? { fuelFrac } : {}),
      ...(cargoKg !== undefined ? { cargoKg } : {}),
      // The mission's airdrop rig stays (an air start on a drop's run-in).
      ...(mission.playerStart.airdrop && aircraftId === mission.playerStart.aircraftId ? { airdrop: mission.playerStart.airdrop } : {}),
      ...(failedEngines !== undefined && failedEngines.length > 0 ? { failedEngines } : {}),
      pos: { x: v[0]!, y: v[1]!, z: v[2]! },
      headingRad: ((v[3] ?? 0) * Math.PI) / 180,
      speedMps: v[4] ?? 200,
    },
  };
}

/** The mission's day temperature (ISA deviation), kept through the weather choice. */
function isaOf(wx: Mission['weather']): { isaDeviationK?: number } {
  return wx.isaDeviationK !== undefined ? { isaDeviationK: wx.isaDeviationK } : {};
}

/**
 * The air for the simulation from the weather choice: 'off' = calm (no wind, gusts or turbulence);
 * fog forms in near-calm air; rain brings gusts and turbulence. Other choices keep the mission's air.
 */
function applyWeatherSetting(mission: Mission): Mission {
  const wx = mission.weather;
  switch (weatherMode) {
    case 'off':
      return { ...mission, weather: { windWorldMps: { x: 0, y: 0, z: 0 }, gustMps: 0, turbulence: 0, ...isaOf(wx) } };
    case 'fog':
      return { ...mission, weather: { windWorldMps: { x: wx.windWorldMps.x * 0.3, y: 0, z: wx.windWorldMps.z * 0.3 }, gustMps: 0, turbulence: 0, ...isaOf(wx) } };
    case 'rain':
      return { ...mission, weather: { ...wx, gustMps: Math.max(wx.gustMps, 6), turbulence: Math.max(wx.turbulence, 0.35) } };
    default:
      return mission;
  }
}

/**
 * Loads a mission's world into the view (terrain streaming, airfields, the renderer's environment),
 * for a flight or for the menu's cinematic. `tier` sets how much terrain streams in.
 */
function setupWorldView(mission: Mission, tier: QualityTier, scripted = false): void {
  const terrainParams = mission.world.terrain as TerrainParams;
  const airportLayouts = mission.world.airports as readonly AirportLayout[];
  const flattenZones: readonly AirportFlattenZone[] = airportLayouts.flatMap((a) => a.flattenZones);
  const navDb = createAirportNavDb(airportLayouts);
  renderer.setNavDb(navDb);
  // The same ground the simulation flies over (airfields flattened), for keeping the camera above it.
  const heightAt = createHeightSampler(terrainParams, flattenZones).heightAt;
  worldHeightAt = heightAt;
  renderer.setGroundHeight(heightAt);
  hud.setRoute((mission.route ?? []).map((w) => ({ name: w.name, ...(w.tot !== undefined ? { tot: w.tot } : {}) })));
  // A scripted mission marks its own objectives (src/script); the threats stay.
  revealedGroups.clear();
  baseSteerpoints = [...buildSteerpoints(mission.groundGroups ?? [], heightAt), ...(scripted ? [] : buildStructureSteerpoints(mission.objectives, airportLayouts))];
  hud.setSteerpoints(baseSteerpoints);
  renderer.setEnvironment(buildSceneEnvironment(terrainParams, airportLayouts, { x: mission.weather.windWorldMps.x, z: mission.weather.windWorldMps.z }));
  renderer.setWeather(weatherMode, newWeatherSeed());

  terrainReady = false;
  pendingTerrainMsgs.length = 0;
  chunkManager?.dispose();
  // createChunkManager itself sends the TerrainInitMessage at construction
  // (src/terrain/chunkManager.ts) — no separate explicit send needed here.
  chunkManager = createChunkManager({ qualityTier: tier, terrainParams, flattenZones }, sendToTerrainWorker);
  chunkManager.onChunkReady((chunk) =>
    renderer.ingestTerrainChunk({
      type: 'chunkReady',
      requestId: -1,
      chunkX: chunk.key.cx,
      chunkZ: chunk.key.cz,
      lod: chunk.key.depth,
      positions: chunk.geometry.positions.buffer as ArrayBuffer,
      normals: chunk.geometry.normals.buffer as ArrayBuffer,
      indices: chunk.geometry.indices.buffer as ArrayBuffer,
      ...(chunk.geometry.features
        ? {
            features: {
              decalPositions: chunk.geometry.features.decalPositions.buffer as ArrayBuffer,
              decalAttribs: chunk.geometry.features.decalAttribs.buffer as ArrayBuffer,
              decalIndices: chunk.geometry.features.decalIndices.buffer as ArrayBuffer,
              treeMatrices: chunk.geometry.features.treeMatrices.map((a) => a.buffer as ArrayBuffer),
              treeColors: chunk.geometry.features.treeColors.map((a) => a.buffer as ArrayBuffer),
              buildingMatrices: chunk.geometry.features.buildingMatrices.buffer as ArrayBuffer,
              buildingColors: chunk.geometry.features.buildingColors.buffer as ArrayBuffer,
              domeMatrices: chunk.geometry.features.domeMatrices.buffer as ArrayBuffer,
              houseMatrices: chunk.geometry.features.houseMatrices.buffer as ArrayBuffer,
              houseColors: chunk.geometry.features.houseColors.buffer as ArrayBuffer,
            },
          }
        : {}),
    })
  );
  chunkManager.onChunkEvicted((key) => renderer.evictTerrainChunk(key.cx, key.cz, key.depth));

}

/** The keys a first-time pilot needs, for the loading screen. */
function firstKeys(): [string[], string][] {
  const k = inputSystem.inputMap.data.keyboard;
  return [
    [[keyLabel(k.axes.pitch.positive), keyLabel(k.axes.pitch.negative)], 'Nose up / down'],
    [[keyLabel(k.axes.roll.negative), keyLabel(k.axes.roll.positive)], 'Roll left / right'],
    [[keyLabel(k.axes.throttle.positive), keyLabel(k.axes.throttle.negative)], 'Throttle up / down'],
    [[keyLabel(k.buttons.afterburner)], 'Afterburner'],
    [[keyLabel(k.buttons.gearToggle)], 'Landing gear'],
    [['F1'], 'All controls'],
  ];
}

/** Dogfight now: the keys that win it. */
function dogfightKeys(): [string[], string][] {
  const k = inputSystem.inputMap.data.keyboard;
  return [
    [[keyLabel(k.axes.pitch.positive), keyLabel(k.axes.pitch.negative)], 'Nose up / down'],
    [[keyLabel(k.axes.roll.negative), keyLabel(k.axes.roll.positive)], 'Roll left / right'],
    [[keyLabel(k.buttons.launch)], 'Fire missile (on LOCK)'],
    [[keyLabel(k.buttons.trigger)], 'Gun (hold)'],
    [[keyLabel(k.buttons.flare)], 'Flares'],
    [[keyLabel(k.buttons.cycleTarget)], 'Pick target'],
    [['F1'], 'All controls'],
  ];
}

function hintKeys(): HintKeys {
  const k = inputSystem.inputMap.data.keyboard;
  return {
    throttleUp: keyLabel(k.axes.throttle.positive),
    throttleDown: keyLabel(k.axes.throttle.negative),
    afterburner: keyLabel(k.buttons.afterburner),
    noseUp: keyLabel(k.axes.pitch.positive),
    gear: keyLabel(k.buttons.gearToggle),
    taxiGuide: keyLabel(k.meta.taxiGuide),
    target: keyLabel(k.buttons.cycleTarget),
    launch: keyLabel(k.buttons.launch),
    weapon: keyLabel(k.buttons.cycleWeapon),
  };
}

/** The mission script's view of this snapshot (src/script/director.ts ScriptFrame), reused. */
const scriptHostiles: ScriptFrame['hostiles'][number][] = [];
const scriptFrame: ScriptFrame = {
  t: 0,
  player: { id: NO_ENTITY_ID, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, headingRad: 0, aglM: 0, onGround: true, alive: false },
  hostiles: scriptHostiles,
  targetId: -1,
  lockState: 0,
  warningBits: 0,
  rwrCount: 0,
  spiValid: false,
  spiX: 0,
  spiZ: 0,
  dlz: 0,
  iasMps: 0,
  altMslM: 190,
  vsMps: 0,
  pitchRad: 0,
  rollRad: 0,
  gearPos: 1,
  gearDown: true,
  airbrake: false,
  afterburner: false,
  thrustFrac: 0,
  throttle: 0,
  weaponIdx: 1,
  radarMode: 0,
  cameraChanges: 0,
  radarRangeChanges: 0,
  trackCount: 0,
  radioBusy: false,
};

const scriptHl = [0, 0, 0, 0];
const scriptN1 = [0, 0, 0, 0];
const scriptRev = [0, 0, 0, 0];
/** Engines of the player's aircraft (a transport's engine-out calls). */
let playerDefEngines = 1;
let scriptAtmosKey = '';
/** The world's ground height (set per world load), for placing a script's ground marks. */
let worldHeightAt: ((x: number, z: number) => number) | undefined;
/** A script's own sky: the cloud deck and visibility, the light going (time of day) and its ground marks. */
function applyScriptAtmosphere(a: ScriptAtmosphere, simSec: number): void {
  const key = JSON.stringify([a.weather, a.markers]);
  if (key !== scriptAtmosKey) {
    scriptAtmosKey = key;
    renderer.setWeatherOverride?.(a.weather ?? null);
    const ground = (p: { x: number; z: number; aglM: number; r: number; g: number; b: number }) => ({ x: p.x, y: (worldHeightAt?.(p.x, p.z) ?? 0) + p.aglM, z: p.z, r: p.r, g: p.g, b: p.b });
    renderer.setMissionMarkers?.(a.markers ? { lamps: a.markers.lamps.map(ground), smoke: a.markers.smoke.map(ground) } : null);
  }
  if (a.timeOfDayH !== undefined) {
    const h = a.timeOfDayH + ((a.timeRate ?? 0) * simSec) / 3600;
    // Ten-second steps: the sky is not re-lit every frame.
    if (Math.abs(h - timeOfDayH) > 1 / 360) {
      timeOfDayH = h;
      renderer.setTimeOfDay(timeOfDayH);
    }
  }
}

/** Runs the mission script on a snapshot: its objective markers into the HUD, its radio calls out. */
function tickMissionScript(view: Float64Array, entityCount: number, playerIndex: number, simSec: number): void {
  const script = missionScript;
  if (!script) return;
  const hudv = (f: number): number => view[HUD_BLOCK_START + f] ?? 0;
  const f = scriptFrame;
  f.t = simSec;
  scriptHostiles.length = 0;
  const pl = f.player;
  pl.alive = false;
  for (let i = 0; i < entityCount; i++) {
    const e = readSnapshotEntity(view, i, scriptEntityScratch);
    if (i === playerIndex) {
      pl.id = e.id;
      pl.x = e.pos.x;
      pl.y = e.pos.y;
      pl.z = e.pos.z;
      pl.vx = e.vel.x;
      pl.vy = e.vel.y;
      pl.vz = e.vel.z;
      pl.alive = e.alive;
      pl.onGround = (e.flags & EntityFlag.OnGround) !== 0;
    } else if (e.kind === 'aircraft' && e.team === 1 && e.alive) {
      scriptHostiles.push({ id: e.id, x: e.pos.x, y: e.pos.y, z: e.pos.z, vx: e.vel.x, vy: e.vel.y, vz: e.vel.z });
    }
  }
  pl.headingRad = hudv(SnapshotHud.HEADING_RAD);
  pl.aglM = hudv(SnapshotHud.ALT_AGL_M);
  f.targetId = hudv(SnapshotHud.TARGET_ID);
  f.lockState = hudv(SnapshotHud.LOCK_STATE);
  f.warningBits = hudv(SnapshotHud.WARNING_BITS);
  f.rwrCount = hudv(SnapshotHud.RWR_COUNT);
  f.spiValid = hudv(SnapshotHud.SPI_VALID) > 0.5;
  f.spiX = hudv(SnapshotHud.SPI_X);
  f.spiZ = hudv(SnapshotHud.SPI_Z);
  f.dlz = hudv(SnapshotHud.DLZ);
  f.iasMps = hudv(SnapshotHud.IAS_MPS);
  f.altMslM = hudv(SnapshotHud.ALT_MSL_M);
  f.vsMps = hudv(SnapshotHud.VSPEED_MPS);
  f.pitchRad = hudv(SnapshotHud.PITCH_RAD);
  f.rollRad = hudv(SnapshotHud.ROLL_RAD);
  f.gearPos = hudv(SnapshotHud.GEAR_POS);
  f.gearDown = lastPlayerGearCmd;
  f.airbrake = lastPlayerAirbrake;
  // The pilot asking for it counts (the burner lights a moment later).
  f.afterburner = pilotInputsScratch.afterburner || (playerIndex >= 0 && readSnapshotEntity(view, playerIndex, scriptEntityScratch).afterburnerOn === true);
  f.thrustFrac = hudv(SnapshotHud.THRUST_FRAC);
  f.throttle = pilotInputsScratch.throttle;
  f.weaponIdx = hudv(SnapshotHud.WEAPON_IDX);
  f.radarMode = hudv(SnapshotHud.RADAR_MODE);
  f.cameraChanges = cameraChangeCount;
  f.radarRangeChanges = radarRangeChangeCount;
  f.trackCount = hudv(SnapshotHud.TRACK_COUNT);
  f.radioBusy = radioPlayer.busy();
  f.fuelKg = hudv(SnapshotHud.FUEL_KG);
  if (playerIndex >= 0) {
    const flags = view[entityFieldOffset(playerIndex, SnapshotEntity.FLAGS)] ?? 0;
    f.fuelDumping = (flags & EntityFlag.FuelDump) !== 0;
    unpackUnits4(view[entityFieldOffset(playerIndex, SnapshotEntity.HIGH_LIFT)] ?? 0, scriptHl);
    f.rampPos = scriptHl[3]!;
    f.flapPos = scriptHl[0]!;
    unpackEngines(view[entityFieldOffset(playerIndex, SnapshotEntity.ENGINES)] ?? 0, scriptN1, scriptRev);
    f.enginesRunning = playerDefEngines > 1 ? scriptN1.slice(0, playerDefEngines).filter((n) => n > 0.05).length : undefined;
  }
  const ad = HUD_BLOCK_START + HUD_EXT_BASE + HUD_AIRDROP_OFFSET;
  f.airdropState = view[ad + SnapshotHudAirdrop.STATE] ?? 0;
  f.airdropLeft = view[ad + SnapshotHudAirdrop.LEFT] ?? 0;
  script.update(f);
  if (script.atmosphere) applyScriptAtmosphere(script.atmosphere(), simSec);
  const marks = script.markers();
  hud.setSteerpoints(marks.length ? [...baseSteerpoints, ...marks] : baseSteerpoints);
  radioPlayer.say(script.drain());
  // A lesson that has ended itself: the debrief (the closing line has been said).
  const out = script.outcome?.();
  if (out && !scriptEnded) {
    scriptEnded = true;
    const mission = currentMission;
    debriefTimer = setTimeout(() => {
      debriefTimer = undefined;
      if (currentMission === mission && (appState === 'gameplay' || appState === 'paused')) showDebrief({ type: 'missionEnded', outcome: out, objectivesCompleted: out === 'success' ? ['lesson'] : [], objectivesTotal: 1 });
    }, 1200);
  }
}

/** The small system notices: what the player's gear, airbrake, flaps, spoilers, ramp and reversers just did (the snapshot's state). */
function updateSystemNotices(view: Float64Array, flapLever: number, flapPos: number): void {
  const pi = readSnapshotHeader(view).playerIndex;
  if (pi < 0 || !systemToasts) return;
  if (appState !== 'gameplay') {
    // Paused / menus: the state keeps being recorded so nothing is announced late.
    systemNotices.reset();
    return;
  }
  unpackUnits4(view[entityFieldOffset(pi, SnapshotEntity.HIGH_LIFT)] ?? 0, hlScratch);
  unpackEngines(view[entityFieldOffset(pi, SnapshotEntity.ENGINES)] ?? 0, n1Scratch, revScratch);
  const flags = view[entityFieldOffset(pi, SnapshotEntity.FLAGS)] ?? 0;
  for (const text of systemNotices.update({
    gearPos: view[entityFieldOffset(pi, SnapshotEntity.GEAR_POS)] ?? 1,
    airbrake: (flags & EntityFlag.AirbrakeOut) !== 0,
    flapLever,
    flapPos,
    slats: hlScratch[1]!,
    spoilers: hlScratch[2]!,
    ramp: hlScratch[3]!,
    reverser: Math.max(...revScratch),
    fuelDump: (flags & EntityFlag.FuelDump) !== 0,
    airdrop: view[HUD_BLOCK_START + HUD_EXT_BASE + HUD_AIRDROP_OFFSET + SnapshotHudAirdrop.STATE] ?? 0,
    airdropLeft: view[HUD_BLOCK_START + HUD_EXT_BASE + HUD_AIRDROP_OFFSET + SnapshotHudAirdrop.LEFT] ?? 0,
  })) systemToasts.show(text);
}

/** A transport's MAWS (missile approach warning) has no RWR scope: a launch is a toast and this tone. */
let playerMaws = false;
let mawsCtx: AudioContext | undefined;
function mawsTone(): void {
  try {
    mawsCtx ??= new AudioContext();
    const ctx = mawsCtx;
    const t0 = ctx.currentTime;
    const g = ctx.createGain();
    g.gain.value = 0;
    g.connect(ctx.destination);
    const osc = ctx.createOscillator();
    osc.type = 'square';
    osc.connect(g);
    // Three fast warbles, 1.2 s: a synthesised warning tone.
    for (let i = 0; i < 6; i++) {
      osc.frequency.setValueAtTime(i % 2 ? 1450 : 1050, t0 + i * 0.2);
      g.gain.setValueAtTime(0.06, t0 + i * 0.2);
      g.gain.setValueAtTime(0, t0 + i * 0.2 + 0.17);
    }
    osc.start(t0);
    osc.stop(t0 + 1.25);
  } catch {
    /* no audio */
  }
}

/** The cargo group of the action bar: ramp, airdrop release and fuel jettison, from the snapshot. */
function cargoBarState(view: Float64Array): NonNullable<Parameters<ActionBar['setState']>[0]['cargo']> {
  const ad = HUD_BLOCK_START + HUD_EXT_BASE + HUD_AIRDROP_OFFSET;
  const state = view[ad + SnapshotHudAirdrop.STATE] ?? 0;
  const left = view[ad + SnapshotHudAirdrop.LEFT] ?? 0;
  const pi = readSnapshotHeader(view).playerIndex;
  const flags = pi >= 0 ? (view[entityFieldOffset(pi, SnapshotEntity.FLAGS)] ?? 0) : 0;
  const dumping = (flags & EntityFlag.FuelDump) !== 0;
  unpackUnits4(pi >= 0 ? (view[entityFieldOffset(pi, SnapshotEntity.HIGH_LIFT)] ?? 0) : 0, scriptHl);
  const ramp = scriptHl[3]!;
  return {
    ramp: ramp > 0.98 ? 'OPEN' : ramp < 0.02 ? 'CLOSED' : inputSystem.isRampOpen() ? 'OPENING' : 'CLOSING',
    drop: state === AirdropStateCode.None ? 'no load' : state === AirdropStateCode.Armed ? `ARMED · ${left}` : `SAFE · ${left}`,
    dump: dumping ? 'JETTISON' : inputSystem.isFuelDumpOn() ? 'MIN FUEL' : 'OFF',
    dropArmed: state === AirdropStateCode.Armed,
    dumping,
  };
}

/** Objective tracker, warnings-as-messages and hints, from the latest snapshot's HUD block. */
function updateFlightOverlay(view: Float64Array): void {
  lastPodFlags = view[HUD_BLOCK_START + SnapshotHud.POD_FLAGS] ?? 0;
  const o = flightOverlay;
  const flight = currentFlight;
  if (!o || !currentMission || (appState !== 'gameplay' && appState !== 'paused')) return;
  const hudv = (f: number): number => view[HUD_BLOCK_START + f] ?? 0;
  const flapLever = view[HUD_BLOCK_START + HUD_EXT_BASE + SnapshotHudExt.FLAP_LEVER] ?? -1;
  const flapPos = view[HUD_BLOCK_START + HUD_EXT_BASE + SnapshotHudExt.FLAP_POS] ?? -1;
  const flaps = flapSetting(playerFlapNames, flapLever, flapPos);
  updateSystemNotices(view, flapLever, flapPos);

  actionBar?.setState({
    ...(flaps ? { flaps: flaps.transit ? `${flaps.name} ${flaps.extending ? '↓' : '↑'}` : flaps.name } : {}),
    camera: podView ? 'Pod' : CAMERA_MODE_NAMES[CAMERA_MODE_CYCLE[cameraModeIndex]!],
    radarMode: hudv(SnapshotHud.RADAR_MODE) === RadarModeCode.acm ? 'ACM · dogfight' : 'RWS · search',
    weapon: WEAPON_SHORT[hudv(SnapshotHud.WEAPON_IDX)] ?? '',
    gear: hudv(SnapshotHud.GEAR_POS) > 0.95 ? 'DOWN' : lastPlayerGearCmd ? 'MOVING' : 'UP',
    airbrake: lastPlayerAirbrake ? 'OUT' : 'IN',
    onGround: lastPlayer.onGround,
    ...(playerCargoControls ? { cargo: cargoBarState(view) } : {}),
  });

  // Objective, or the nearest friendly base in Free Flight.
  const scripted = missionScript?.objective();
  if (scripted) o.setMissionObjective(scripted);
  if (!flight) return;
  if (scripted) {
    /* the script keeps the tracker */
  } else if (flight.kind === 'mission') {
    const entry = missionEntry(flight.id);
    o.setObjective('Objective', entry?.objective ?? '', entry?.targets !== undefined ? `Destroyed ${statGroundKills} / ${entry.targets}` : `Destroyed ${statKills} / ${banditsTotal}`);
  } else if (lastPlayer.valid) {
    let best: AirportLayout | undefined;
    let bd = Infinity;
    for (const a of currentMission.world.airports as readonly AirportLayout[]) {
      if (a.side === 'hostile') continue;
      const d = Math.hypot(a.referenceWorldX - lastPlayer.x, a.referenceWorldZ - lastPlayer.z);
      if (d < bd) {
        bd = d;
        best = a;
      }
    }
    if (best) {
      const brg = ((Math.atan2(best.referenceWorldX - lastPlayer.x, -(best.referenceWorldZ - lastPlayer.z)) * 180) / Math.PI + 360) % 360;
      o.setObjective('Nearest base', best.name, bd < 1500 ? 'Overhead' : `${(bd / 1000).toFixed(1)} km · bearing ${String(Math.round(brg) % 360).padStart(3, '0')}°`);
    }
  }

  // Missile launch warning and dropped tanks.
  const warn = hudv(SnapshotHud.WARNING_BITS);
  if ((warn & WarningBit.MissileLaunch) !== 0 && (lastWarningBits & WarningBit.MissileLaunch) === 0) {
    o.message(playerMaws ? 'MISSILE LAUNCH: flares!' : 'Missile launched at you!', true);
    if (playerMaws) {
      systemToasts?.show('MAWS: missile launch, flares');
      mawsTone();
    }
  }
  lastWarningBits = warn;
  const tank = hudv(SnapshotHud.TANK_FUEL_KG);
  if (lastTankFuelKg >= 0 && tank < 0) o.message('Tanks dropped');
  lastTankFuelKg = tank;

  // Flight School: the lesson's prompt instead of the hints, and its buttons lit.
  const lesson = missionScript?.prompt ? missionScript.prompt() : undefined;
  if (missionScript?.prompt) {
    o.setHint(lesson && appState === 'gameplay' ? promptKeyText(lesson.text) : undefined, true);
    actionBar?.highlight(lesson ? lesson.highlight.flatMap((c) => PROMPT_BUTTONS[c] ?? []) : []);
    return;
  }
  actionBar?.highlight([]);
  // First-flight hints.
  if (!hintsEnabled || appState !== 'gameplay') {
    o.setHint(undefined);
    return;
  }
  const weapon = hudv(SnapshotHud.WEAPON_IDX);
  const hint = pickHint(
    {
      t: latestSimTimeSec - sessionStartSimTimeSec,
      start: flight.kind === 'free' ? flight.setup.start : missionStartKind(flight.id),
      fightOn: flight.kind === 'mission' && (flight.id === DOGFIGHT.id || flight.id === FRIEND_DUEL.id),
      mission: flight.kind === 'mission',
      onGround: lastPlayer.onGround,
      speedMps: lastPlayer.speedMps,
      aglM: hudv(SnapshotHud.ALT_AGL_M),
      vsMps: hudv(SnapshotHud.VSPEED_MPS),
      gearPos: hudv(SnapshotHud.GEAR_POS),
      taxiGuideOn: hud.hasTaxiGuide(),
      hasTarget: hudv(SnapshotHud.TARGET_ID) !== NO_ENTITY_ID,
      locked: hudv(SnapshotHud.LOCK_STATE) === LockStateCode.locked,
      missileSelected: weapon === WeaponKindCode.ir_missile || weapon === WeaponKindCode.radar_missile,
      missilesFired: playerMissilesFired,
    },
    hintsDone
  );
  o.setHint(hint ? hintText(hint, hintKeys()) : undefined);
}

/** How a mission starts the player: parked (shelter) or on a runway. */
function missionStartKind(id: BuiltinMissionId): 'parked' | 'runway' {
  return resolveBuiltinMission(id).playerStart.parkingSpotId ? 'parked' : 'runway';
}

/** Dev aid: ?mission=<built-in mission id>. */
function devMissionId(): BuiltinMissionId | undefined {
  const id = new URLSearchParams(location.search).get('mission');
  return id && isBuiltinMissionId(id) ? id : undefined;
}
let devAutoStart = false;

/** A flight being loaded: waits for the terrain around the aircraft, then for Start. */
let pendingStart: { loading: LoadingScreenHandle; simReady: boolean; t0: number; shown: boolean } | undefined;

/** The intro the next launch plays (launchFlight sets it, launchMission starts it). */
let pendingIntro: { script: BriefingScript; holdSec?: number } | undefined;
/** The campaign mission intro playing over the loading flight (src/briefing/intro.ts). */
let briefingIntro: BriefingIntro | undefined;
/** Dev aid: ?briefing=<mission id>[,<t>] starts that campaign mission from its intro (held at t s). */
const devBriefing = ((): { id: BuiltinMissionId; holdSec?: number } | undefined => {
  const v = new URLSearchParams(location.search).get('briefing')?.split(',');
  if (!v?.[0] || !isBuiltinMissionId(v[0]) || !briefingFor(v[0])) return undefined;
  const t = v[1] !== undefined ? Number(v[1]) : NaN;
  return { id: v[0], ...(Number.isFinite(t) ? { holdSec: t } : {}) };
})();

function stopBriefingIntro(): void {
  briefingIntro?.destroy();
  briefingIntro = undefined;
}

function tickPendingStart(nowMs: number): void {
  const p = pendingStart;
  if (!p) return;
  if (!p.simReady) {
    briefingIntro?.setProgress(0.1, 'Starting simulation…');
    return;
  }
  if (p.shown) return;
  const prog = chunkManager?.loadProgress() ?? { resident: 0, desired: 0 };
  const frac = prog.desired > 0 ? prog.resident / prog.desired : 0;
  const elapsed = nowMs - p.t0;
  const jetReady = renderer.aircraftModelReady();
  const label = frac >= 0.9 && !jetReady ? 'Loading aircraft…' : 'Loading terrain…';
  p.loading.setProgress(0.2 + 0.8 * frac, label);
  briefingIntro?.setProgress(0.2 + 0.8 * frac, label);
  if ((playerEntityId !== NO_ENTITY_ID && frac >= 0.9 && jetReady && elapsed > 800) || elapsed > 20000) {
    p.shown = true;
    if (briefingIntro) {
      // The intro covers the loading screen: its Skip / Continue starts the flight.
      briefingIntro.setReady(() => {
        stopBriefingIntro();
        if (pendingStart !== p) return;
        pendingStart = undefined;
        resumeFlight();
      });
      return;
    }
    if (devAutoStart) {
      pendingStart = undefined;
      resumeFlight();
      return;
    }
    p.loading.setReady('Start  (Space)', () => {
      if (pendingStart !== p) return;
      pendingStart = undefined;
      if (duel) {
        p.loading.setWaiting('Waiting for your friend to press Start…');
        duel.sayReady();
      } else resumeFlight();
    });
  }
}

// -----------------------------------------------------------------------------
// The menu's cinematic (src/ui/showcase.ts): five shots of Bhisiana (Bathinda), looping behind the
// menus. The base's world loads once (capped at High quality); each shot waits for the terrain
// around its camera before fading in, and fades to black before the next.
// -----------------------------------------------------------------------------

const SHOWCASE_FADE_SEC = 1.6;
const SHOWCASE_LOAD_TIMEOUT_SEC = 10;
let showcaseActive = false;
let showcaseIndex = 0;
let showcaseScene: ShowcaseScene | undefined;
let showcasePhase: 'loading' | 'playing' = 'loading';
let showcaseT = 0;
let fadeEl: HTMLDivElement | undefined;
/** The shot's caption, lower right under the menus (src/ui/ui.css .tj-shot-caption). */
let captionEl: HTMLDivElement | undefined;

function setShowcaseCaption(c: ShowcaseScene['caption'] | undefined, shot: number): void {
  if (!captionEl) {
    captionEl = document.createElement('div');
    captionEl.className = 'tj-shot-caption tj-passive';
    captionEl.setAttribute('aria-hidden', 'true');
    uiRoot.prepend(captionEl);
  }
  captionEl.classList.remove('tj-shot-caption--on');
  if (!c) return;
  const n = SHOWCASE_SHOTS.length;
  captionEl.innerHTML = '';
  const num = document.createElement('span');
  num.className = 'tj-shot-num';
  num.textContent = `${String((shot % n) + 1).padStart(2, '0')} / ${String(n).padStart(2, '0')}`;
  const title = document.createElement('span');
  title.className = 'tj-shot-title';
  title.textContent = c.title;
  const place = document.createElement('span');
  place.className = 'tj-shot-place';
  place.textContent = c.place;
  captionEl.append(num, title, place);
}

function setFade(black: boolean): void {
  if (!fadeEl) {
    fadeEl = document.createElement('div');
    fadeEl.className = 'tj-fade tj-passive';
    uiRoot.prepend(fadeEl);
  }
  fadeEl.style.transitionDuration = `${SHOWCASE_FADE_SEC}s`;
  fadeEl.classList.toggle('tj-fade--black', black);
}

/** The cinematic's shots, in order (all at Bhisiana: INS Hansa is left out until it is tested). */
const SHOWCASE_SHOTS = [airToAirScene, lowPassScene, approachScene, taxiScene, nightDepartureScene] as const;
/** The world the cinematic has loaded (a new one only when the base changes). */
let showcaseWorldBase: string | undefined;

function showcaseSceneFor(index: number): ShowcaseScene | undefined {
  const base = baseInfo('bathinda');
  const mission = resolveBuiltinMission(base.freeMissionId);
  const layout = (mission.world.airports as readonly AirportLayout[]).find((a) => a.id === base.airportId);
  if (!layout) return undefined;
  const wind = mission.weather.windWorldMps;
  const rwyId = activeRunway(layout, { x: wind.x, z: wind.z });
  const runway = layout.runways.find((r) => r.id === rwyId) ?? layout.runways[0];
  if (!runway) return undefined;
  const list = devShowcase?.promo ? PROMO_SHOTS : devShowcase?.reel ? REEL_SHOTS : SHOWCASE_SHOTS;
  const shot = list[((index % list.length) + list.length) % list.length]!;
  const scene = shot(layout, runway);
  // Dev hold: the shot itself, for tools (tools/promo/promoAudio.mjs samples it for the sound mix).
  if (devShowcase) (globalThis as { __showcaseScene?: ShowcaseScene }).__showcaseScene = scene;
  weatherMode = 'clear';
  renderer.setWeather(weatherMode, 7);
  if (showcaseWorldBase !== base.id) {
    setupWorldView(mission, currentQualityTier === 'ultra' ? 'high' : currentQualityTier);
    showcaseWorldBase = base.id;
  }
  timeOfDayH = scene.timeOfDayH;
  renderer.setTimeOfDay(timeOfDayH);
  return scene;
}

/**
 * The loadout's 3D view (src/ui/hangarView.ts): the cinematic gives way to the jet in a hangar at
 * Bathinda, showing the fit being edited, until the editor closes (the cinematic then carries on
 * from the shot it left). Only while the cinematic plays (it has the base's world loaded).
 */
function openLoadoutView(fit: LoadoutFit): LoadoutView | undefined {
  if (!showcaseActive || devShowcase) return undefined;
  const base = baseInfo('bathinda');
  const mission = resolveBuiltinMission(base.freeMissionId);
  const layout = (mission.world.airports as readonly AirportLayout[]).find((a) => a.id === base.airportId);
  const bay = layout ? findHangarBay(layout) : undefined;
  if (!layout || !bay) return undefined;
  return showHangarScene(createHangarScene(layout, bay, playerAircraft, fit));
}

/** The C-17's load planner's view: the aircraft in Bathinda's biggest hangar, ramp down. */
function openTransportView(): TransportLoadView | undefined {
  if (!showcaseActive || devShowcase) return undefined;
  const c17 = getAircraftDefinition('c-17');
  const base = baseInfo('bathinda');
  const mission = resolveBuiltinMission(base.freeMissionId);
  const layout = (mission.world.airports as readonly AirportLayout[]).find((a) => a.id === base.airportId);
  const bay = layout ? findHangarBay(layout, C17_HANGAR_FIT) : undefined;
  if (!c17 || !layout || !bay) return undefined;
  return showHangarScene(createHangarScene(layout, bay, c17, {}, C17_HANGAR_SUBJECT));
}

/** Puts a hangar scene in place of the cinematic until closed (the cinematic then carries on). */
function showHangarScene(scene: HangarScene): LoadoutView {
  scene.setOffsetX(window.innerWidth > 760 ? 0.2 : 0);
  const resume = showcaseIndex;
  showcaseScene = scene;
  showcasePhase = 'loading';
  showcaseT = 0;
  setFade(true);
  setShowcaseCaption(undefined, 0);
  weatherMode = 'clear';
  renderer.setWeather(weatherMode, 7);
  timeOfDayH = scene.timeOfDayH;
  renderer.setTimeOfDay(timeOfDayH);
  renderer.setShowcase(scene.frame(0));
  let open = true;
  return {
    setFit: (f) => scene.setFit(f),
    orbitBy: (a, b, z) => scene.orbitBy(a, b, z),
    setDragging: (on) => scene.setDragging(on),
    close: () => {
      if (!open) return;
      open = false;
      if (showcaseActive && showcaseScene === scene) enterShowcaseScene(resume + 1);
    },
  };
}

function enterShowcaseScene(index: number): void {
  showcaseIndex = index;
  showcaseScene = showcaseSceneFor(index);
  showcasePhase = 'loading';
  showcaseT = 0;
  setFade(true);
  setShowcaseCaption(showcaseScene?.caption, ((index % SHOWCASE_SHOTS.length) + SHOWCASE_SHOTS.length) % SHOWCASE_SHOTS.length);
  if (showcaseScene) renderer.setShowcase(showcaseScene.frame(0));
}

/** Plays the cinematic behind the menus (no-op if already playing). */
/**
 * Dev aid: ?showcase=<shot>,<t>[,near][,z<k>][,o<x>] holds the cinematic at shot 0 (air-to-air), 1 (low pass), 2 (approach), 3 (taxi) or 4 (night take-off), t s
 * in; `near` moves the camera to 25 m beside the jet (for checking it against the ground); `z0.6`
 * narrows the lens to 0.6 of the shot's and `o0.3` puts the subject 0.3 of the width right of
 * centre (for stills, e.g. the landing page's captures). `r<i>` in place of the shot holds the
 * landing page's reel shot i instead (src/ui/reel.ts, rendered by tools/site/captureReel.mjs), and
 * `p<i>` the promo's shot i (src/ui/promo.ts, tools/promo/capturePromo.mjs).
 */
const devShowcase = ((): { index: number; t: number; near: boolean; zoom: number; offsetX?: number; reel: boolean; promo: boolean } | undefined => {
  const v = new URLSearchParams(location.search).get('showcase')?.split(',');
  if (!v || v.length < 2) return undefined;
  const reel = v[0]!.startsWith('r');
  const promo = v[0]!.startsWith('p');
  const index = Number(reel || promo ? v[0]!.slice(1) : v[0]);
  const t = Number(v[1]);
  const opt = (k: string): number | undefined => {
    const o = v.slice(2).find((x) => x.startsWith(k));
    const n = o === undefined ? NaN : Number(o.slice(1));
    return Number.isFinite(n) ? n : undefined;
  };
  const z = opt('z');
  const o = opt('o');
  if (!Number.isFinite(index) || !Number.isFinite(t)) return undefined;
  return { index, t, reel, promo, near: v.includes('near'), zoom: z !== undefined && z > 0 ? z : 1, ...(o !== undefined ? { offsetX: o } : {}) };
})();

function devShowcaseFrame(sc: ShowcaseScene, t: number): ShowcaseFrame {
  const fr = sc.frame(t);
  const jet = fr.aircraft[0];
  if (devShowcase && devShowcase.zoom !== 1) fr.fovDeg *= devShowcase.zoom;
  if (devShowcase?.offsetX !== undefined) fr.offsetX = devShowcase.offsetX;
  if (!devShowcase?.near || !jet) return fr;
  const vh = Math.hypot(jet.vel.x, jet.vel.z) || 1;
  fr.camPos.x = jet.pos.x - (jet.vel.z / vh) * 25;
  fr.camPos.y = jet.pos.y + 1.5;
  fr.camPos.z = jet.pos.z + (jet.vel.x / vh) * 25;
  fr.lookAt.x = jet.pos.x;
  fr.lookAt.y = jet.pos.y;
  fr.lookAt.z = jet.pos.z;
  fr.fovDeg = 35;
  fr.offsetX = 0;
  return fr;
}

/** Resolves once the page has painted (or after 100 ms in a background tab, where frames stop). */
function nextPaint(): Promise<void> {
  return new Promise((resolve) => {
    requestAnimationFrame(() => setTimeout(resolve, 0));
    setTimeout(resolve, 100);
  });
}

let showcaseStartPending = false;
/**
 * Starts the cinematic once the menu over it has painted: setting up its world (the base's
 * airfield, the terrain streaming) takes a while on a slow PC, and done first it held the menu back
 * (the cinematic is behind black until it has loaded either way).
 */
function startShowcaseSoon(): void {
  if (showcaseActive || showcaseStartPending || !renderer) return;
  showcaseStartPending = true;
  hudCanvas.style.visibility = 'hidden';
  setFade(true);
  void nextPaint()
    .then(() => prepareAirfields(resolveBuiltinMission(baseInfo('bathinda').freeMissionId).world.airports as readonly AirportLayout[]))
    .then(() => {
      showcaseStartPending = false;
      if (appState === 'mainMenu' || appState === 'duelLobby') startShowcase();
    });
}

function startShowcase(): void {
  if (showcaseActive || !renderer) return;
  showcaseActive = true;
  hudCanvas.style.visibility = 'hidden';
  enterShowcaseScene(devShowcase?.index ?? 0);
}

function stopShowcase(): void {
  if (!showcaseActive) {
    // Left the menu before the cinematic started (startShowcaseSoon): undo its black and hidden HUD.
    if (showcaseStartPending) {
      hudCanvas.style.visibility = 'visible';
      setFade(false);
    }
    return;
  }
  showcaseActive = false;
  showcaseScene = undefined;
  // A flight loads its own world; the cinematic reloads the base's when it starts again.
  showcaseWorldBase = undefined;
  renderer.setShowcase(null);
  hudCanvas.style.visibility = 'visible';
  setFade(false);
  setShowcaseCaption(undefined, 0);
}

function tickShowcase(dtSec: number): void {
  const sc = showcaseScene;
  if (!showcaseActive || !sc) return;
  if (showcasePhase === 'loading') {
    // Hold on black until the terrain around the camera has loaded.
    renderer.setShowcase(sc.frame(0));
    showcaseT += dtSec;
    const prog = chunkManager?.loadProgress() ?? { resident: 0, desired: 0 };
    if ((prog.desired > 0 && prog.resident / prog.desired >= 0.9 && renderer.aircraftModelReady() && showcaseT > 0.8) || showcaseT > SHOWCASE_LOAD_TIMEOUT_SEC) {
      showcasePhase = 'playing';
      showcaseT = 0;
      setFade(false);
      captionEl?.classList.add('tj-shot-caption--on');
    }
    return;
  }
  if (devShowcase) {
    renderer.setShowcase(devShowcaseFrame(sc, (globalThis as { __showcaseT?: number }).__showcaseT ?? devShowcase.t));
    return;
  }
  showcaseT += dtSec;
  renderer.setShowcase(sc.frame(showcaseT));
  if (showcaseT > sc.durationSec - SHOWCASE_FADE_SEC) {
    setFade(true);
    captionEl?.classList.remove('tj-shot-caption--on');
  }
  if (showcaseT >= sc.durationSec) enterShowcaseScene(showcaseIndex + 1);
}

function launchMission(missionIn: Mission, opts: { title: string; airStart: boolean; throttle?: number; ownWeather?: boolean }): void {
  if (pendingIntro && !briefingIntro) {
    // A campaign mission's intro goes up first and paints its opening (black, the security card):
    // the set-up below holds the page for a few seconds on a slow PC, and it now does so under the
    // intro instead of over a frozen briefing screen.
    const pi = pendingIntro;
    stopShowcase();
    destroyCurrentScreen();
    appState = 'loading';
    briefingIntro = createBriefingIntro(uiRoot.parentElement ?? document.body, pi.script, {
      tier: currentQualityTier,
      audio: { bus: audioBus, baseUrl: SITE_ROOT },
      grid: briefingGrid(),
      ...(pi.holdSec !== undefined ? { holdAtSec: pi.holdSec } : {}),
    });
    setTimeout(() => {
      if (pendingIntro !== pi) return;
      pendingIntro = undefined;
      launchMission(missionIn, opts);
    }, 650);
    return;
  }
  stopShowcase();
  // A Flight School lesson flies its own (tuned) wind and gusts whatever the sky looks like.
  const mission = opts.ownWeather ? applyDevStart(missionIn) : applyWeatherSetting(applyDevStart(missionIn));
  // An air start (a free-flight air start, a mission that starts in the air, or the dev ?start=):
  // gear up and cruise power. Missions used to pass airStart: false and start airborne gear-down at idle.
  const ps = mission.playerStart;
  const airStart = opts.airStart || (ps.pos !== undefined && ps.runwayId === undefined && ps.parkingSpotId === undefined && (ps.speedMps ?? 0) > 0);
  destroyCurrentScreen();
  appState = 'loading';
  const loading = createLoadingScreen(uiRoot, { title: opts.title, eyebrow: 'Loading', tips: mission.id === DOGFIGHT.id || mission.id === FRIEND_DUEL.id ? dogfightKeys() : firstKeys() });
  currentScreen = loading;
  loading.setProgress(0, 'Loading mission…');
  pendingStart = { loading, simReady: false, t0: performance.now(), shown: false };
  flightOverlay?.clear();
  hintsDone = new Set();
  playerMissilesFired = 0;
  lastWarningBits = 0;
  lastTankFuelKg = -1;
  banditsTotal = missionIn.aiFlights.filter((f) => f.team === 1).reduce((n, f) => n + (f.count ?? 1), 0);
  // Gear lever and throttle to suit the start (the gear lever otherwise keeps the last flight's).
  inputSystem.setGearDown(!airStart);
  // Flaps up for every new flight; the HUD's flap cue and the notices learn the aircraft's detents.
  inputSystem.setFlapLever(0);
  inputSystem.setFuelDump(false);
  inputSystem.setRampOpen(false);
  const playerDef = getAircraftDefinition(mission.playerStart.aircraftId ?? tejasDefinition.id) ?? tejasDefinition;
  playerCargoControls = playerDef.airdrop !== undefined || playerDef.fuelDump !== undefined;
  playerMaws = !!playerDef.maws;
  playerFlapNames = playerDef.highLift?.detents.map((d) => d.name);
  hud.setFlapDetents?.(playerFlapNames);
  ambience.setAircraft(playerDef);
  systemNotices.reset({ transport: playerDef.highLift !== undefined, ...(playerFlapNames ? { flapNames: playerFlapNames } : {}) });
  systemToasts?.clear();
  lightMode = DEFAULT_LIGHT_MODE;
  masterArm = true;
  if (podView) togglePodView();
  inputSystem.setThrottle(airStart ? (opts.throttle ?? 0.8) : 0);

  currentMission = mission;
  armDogfight = mission.id === DOGFIGHT.id || mission.id === FRIEND_DUEL.id;
  playerEntityId = NO_ENTITY_ID;
  voiceWarnings = createVoiceWarningState();
  rwrTones.reset();
  statKills = 0;
  statGroundKills = 0;
  statDeaths = 0;
  statShotsFiredGun = 0;
  statShotsHitGun = 0;
  statMissilesFired = 0;
  statMissilesHit = 0;
  // Each launch starts a new world whose clock starts at 0.
  latestSimTimeSec = 0;
  sessionStartSimTimeSec = 0;

  if (debriefTimer) clearTimeout(debriefTimer);
  debriefTimer = undefined;
  radioPlayer.silence();
  cameraChangeCount = 0;
  radarRangeChangeCount = 0;
  scriptEnded = false;
  missionScript = createMissionScript(mission);
  scriptAtmosKey = '';
  renderer.setWeatherOverride?.(null);
  renderer.setMissionMarkers?.(null);
  playerDefEngines = playerDef.engines?.length ?? 1;
  setupWorldView(mission, currentQualityTier, !!missionScript);

  hud.setTaxiGuide(null);
  const airportLayouts = mission.world.airports as readonly AirportLayout[];
  hud.setAirbases(buildHudAirbases(airportLayouts, homeAirportIdFor(mission.playerStart, airportLayouts)));
  lastPlayer.valid = false;

  loading.setProgress(0.1, 'Starting simulation…');
  // The flight is held until Start; one snapshot still arrives so terrain streams around the aircraft.
  simWorker.postMessage({ type: 'init', mission, qualityTier: currentQualityTier, startPaused: true } satisfies SimInitMessage);

  const starting = pendingStart;
  const onReady = (e: MessageEvent<SimToMainMessage>): void => {
    if (e.data.type === 'ready') {
      simWorker.removeEventListener('message', onReady as EventListener);
      if (pendingStart === starting && starting) {
        starting.simReady = true;
        starting.t0 = performance.now();
      }
    }
  };
  simWorker.addEventListener('message', onReady as EventListener);
}

// -----------------------------------------------------------------------------
// Boot sequence (10-core-worker.md section 4.10.2).
// -----------------------------------------------------------------------------

/** Settings: the centre HUD (horizon, flight-path marker) in the outside views; the HUD view always has it. */
let centreHudOutside = true;
async function boot(): Promise<void> {
  startAnalytics();
  uiRoot = document.getElementById('ui-root') as HTMLElement;
  renderCanvas = document.getElementById('render-canvas') as HTMLCanvasElement;
  hudCanvas = document.getElementById('hud-canvas') as HTMLCanvasElement;

  const loading = createLoadingScreen(uiRoot);
  currentScreen = loading;
  loading.setProgress(0, 'Detecting quality tier…');

  const persisted = loadPersistedSettings();
  if (persisted && persisted.qualityTierOverride !== 'auto') {
    currentQualityTier = persisted.qualityTierOverride;
  } else if (persisted && persisted.cachedAutoTier) {
    currentQualityTier = persisted.cachedAutoTier;
  } else {
    const benchCanvas = document.createElement('canvas');
    const report = await detectQualityTier(benchCanvas);
    currentQualityTier = report.tier;
    savePersistedSettings({ qualityTierOverride: 'auto', version: 1, cachedAutoTier: currentQualityTier });
  }
  currentSpeedUnit = persisted?.speedUnit ?? SpeedUnit.Mps;
  orientationPrompt = mountOrientationPrompt(uiRoot);
  flightOverlay = createFlightOverlay(uiRoot);
  actionBar = createActionBar(flightOverlay.root, doBarAction);
  systemToasts = createToastStack(flightOverlay.root);
  actionBarEnabled = persisted?.actionBar ?? true;

  loading.setProgress(0.3, 'Starting simulation…');
  // Let the loading screen show before the renderer's set-up (a second or more on a slow PC).
  await nextPaint();
  await initWorkersAndRenderer(currentQualityTier);
  hud.setSpeedUnit(currentSpeedUnit);
  inputSystem.setAlphaLimiterDisabled((persisted?.alphaLimiterEnabled ?? true) === false);
  if (persisted?.controlRates) inputSystem.setControlRates(persisted.controlRates);
  weatherMode = persisted?.weatherMode ?? (persisted?.weatherEnabled === false ? 'off' : 'clear');
  timeOfDayH = DEV_TOD_H ?? persisted?.timeOfDayH ?? 10.5;
  renderer.setTimeOfDay(timeOfDayH);
  renderer.setWeather(weatherMode, newWeatherSeed());
  // Size renderer/HUD from the current window/DPR once, synchronously, right
  // now — before the first requestAnimationFrame(frame) callback draws
  // anything. onResize() is otherwise wired only as a 'resize' listener
  // (wireGlobalListeners, below), which on many mobile browsers never fires
  // after initial load; without this call the render/HUD canvases stay at
  // the HTML5 default backing-store size (300x150) for the whole session.
  onResize();
  applyMouseSettings(inputSystem.inputMap.data.mouse.enabled, persisted?.mouseSensitivity ?? 1, inputSystem.inputMap.data.mouse.invertPitch ?? false);
  hintsEnabled = persisted?.hintsEnabled ?? true;
  applyAimingHelp(persisted?.aimingHelp ?? AimingHelp.Cues);
  centreHudOutside = persisted?.centreHudOutside ?? true;
  applyCentreHud();
  applyAudioVolumes(persisted?.audio ?? DEFAULT_AUDIO_VOLUMES);
  applyCameraSettings(persisted?.camera ?? DEFAULT_CAMERA_SETTINGS);
  // Browsers let audio start only after a key press or click.
  const unlockAudio = (): void => {
    audioBus.resume();
    voicePlayer.preload();
    radioPlayer.preload();
  };
  window.addEventListener('keydown', unlockAudio, { capture: true });
  window.addEventListener('pointerdown', unlockAudio, { capture: true });
  // Offline play and install: production builds only (a cached dev server would serve stale code).
  if (import.meta.env.PROD) void registerServiceWorker('../service-worker.js');
  loading.setProgress(1, 'Ready');
  destroyCurrentScreen();
  if (isTouchFirstDevice() && sessionStorageGet('tejas.deviceNotice') === null) {
    currentScreen = createDeviceNotice(uiRoot, {
      onContinue: () => {
        sessionStorageSet('tejas.deviceNotice', '1');
        const code = duelCodeOf(location.hash);
        showMainMenu();
        if (code && DUEL_SERVER) openDuel(code);
      },
    });
  } else if (devBriefing) {
    // Dev aid (?briefing=<mission id>[,<t>]): the campaign mission's intro over its loading, as from the Missions screen.
    const id = devBriefing.id;
    const own = missionEntry(id);
    launchFlight({ kind: 'mission', id, difficulty: 'veteran', loadout: {}, ...(own?.transport ? { transport: { ...own.transport } } : {}) }, { intro: true, ...(devBriefing.holdSec !== undefined ? { introHoldSec: devBriefing.holdSec } : {}) });
  } else if (devMissionId()) {
    // Dev aid: feed SimEvents straight to the renderer (e.g. groundImpact / groundKill to look at effects).
    (globalThis as { __injectEvents?: (evs: SimEvent[]) => void }).__injectEvents = (evs) => renderer.ingestEvents(evs);
    // Dev aid (?mission=<id>, with ?start= / ?cam=): straight into a mission, starting as soon as it loads.
    devAutoStart = true;
    const id = devMissionId()!;
    if (isTraining(id)) launchFlight({ kind: 'mission', id, difficulty: 'rookie', loadout: {} });
    else launchMission(resolveBuiltinMission(id), { title: id, airStart: (new URLSearchParams(location.search).get('start') ?? '') !== '' });
  } else {
    showMainMenu();
    openHash();
  }
}

function sessionStorageGet(key: string): string | null {
  try {
    return sessionStorage.getItem(key);
  } catch {
    return null;
  }
}
function sessionStorageSet(key: string, value: string): void {
  try {
    sessionStorage.setItem(key, value);
  } catch {
    // ignored
  }
}

// -----------------------------------------------------------------------------
// Per-frame loop, resize, pause, meta actions (10-core-worker.md section
// 4.10.4).
// -----------------------------------------------------------------------------

const pilotInputsScratch: PilotInputs = {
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
};

let lastFrameMs = performance.now();
let introSkipFrames = 0;
let lastWorldCamera: CameraState | undefined;
function frame(nowMs: number): void {
  const dtSec = Math.min((nowMs - lastFrameMs) / 1000, 0.25);
  lastFrameMs = nowMs;
  if (appState === 'gameplay' && renderer && hud && inputSystem) {
    inputSystem.update(undefined as never, dtSec, pilotInputsScratch);
    pilotInputsScratch.lights = LIGHT_MODES[lightMode]!.flags;
    applyCockpitPulses();
    renderer.setCockpitControls({
      pitch: pilotInputsScratch.pitch,
      roll: pilotInputsScratch.roll,
      yaw: pilotInputsScratch.yaw,
      throttle: pilotInputsScratch.throttle,
      afterburner: pilotInputsScratch.afterburner,
      brakes: pilotInputsScratch.brakes,
      trigger: pilotInputsScratch.trigger || pilotInputsScratch.launch,
    });
    if (!masterArm) {
      pilotInputsScratch.trigger = false;
      pilotInputsScratch.launch = false;
    }
    // In the pod view the arrow keys slew the pod (they look round in the other views).
    pilotInputsScratch.podSlewX = podView ? (lookKeys.has('ArrowRight') ? 1 : 0) - (lookKeys.has('ArrowLeft') ? 1 : 0) : 0;
    pilotInputsScratch.podSlewY = podView ? (lookKeys.has('ArrowUp') ? 1 : 0) - (lookKeys.has('ArrowDown') ? 1 : 0) : 0;
    simWorker.postMessage({ type: 'input', entityId: playerEntityId, inputs: pilotInputsScratch } as const);
  }
  if (appState !== 'gameplay' && cockpitTip && cockpitTip.style.display !== 'none') hideCockpitTip();
  if (appState !== 'gameplay') {
    releaseTone.silence();
    rwrTones.silence();
    voicePlayer.silence();
    radioPlayer.silence();
    ambience.silence();
    lastAudioSimSec = -1;
  }
  voicePlayer.update();
  radioPlayer.update();
  tickPendingStart(nowMs);
  tickDuel(nowMs);
  tickShowcase(dtSec);
  tickLookKeys(dtSec);
  flightOverlay?.setVisible(appState === 'gameplay');
  if (actionBar) {
    const scheme = inputSystem?.getControlScheme();
    const show = actionBarEnabled && scheme !== 'touch' && scheme !== 'touchGyro';
    actionBar.setVisible(appState === 'gameplay' && show);
    hud?.setLeftInset?.(show ? actionBar.widthPx() : 0);
  }
  if (renderer && hud && appState === 'gameplay' && !podView && CAMERA_MODE_CYCLE[cameraModeIndex] === 'cockpit') {
    // HUD only: the HUD is fixed to the nose, so it goes while you glance away and back after.
    const glancing = (renderer.glanceRad?.() ?? 0) > 0.12;
    if (glancing !== hudGlanceHidden) {
      hudGlanceHidden = glancing;
      hud.setOverlayMode(glancing ? 'helmet' : 'full');
    }
  } else hudGlanceHidden = false;
  // Under the mission intro the world is hidden: drawn one frame in four (terrain still streams and
  // uploads), so the intro and the loading get the time on a slow PC.
  const underIntro = briefingIntro?.covering() === true;
  if (renderer && hud && (!underIntro || ++introSkipFrames % 4 === 0 || !lastWorldCamera)) {
    const camera: CameraState = renderer.renderFrame(nowMs);
    lastWorldCamera = camera;
    if (appState === 'gameplay') ambience.listen(camera, podView, CAMERA_MODE_CYCLE[cameraModeIndex] === 'flyby');
    hud.renderFrame(nowMs, camera);
    chunkManager?.update(camera.worldPos, currentQualityTier);
  } else if (lastWorldCamera) chunkManager?.update(lastWorldCamera.worldPos, currentQualityTier);
  requestAnimationFrame(frame);
}

function onResize(): void {
  if (!renderer || !hud) return;
  const dpr = window.devicePixelRatio || 1;
  renderer.resize(window.innerWidth, window.innerHeight, dpr);
  hud.resize(window.innerWidth, window.innerHeight, dpr);
}

function wireGlobalListeners(): void {
  window.addEventListener('resize', onResize);
  document.addEventListener('visibilitychange', () => {
    // Leaving the tab in flight opens the pause menu (the flight then waits for Resume).
    if (document.visibilityState === 'hidden' && appState === 'gameplay') showPauseMenu();
  });
  // The same links when the hash changes on an open game page (menus only).
  window.addEventListener('hashchange', () => {
    if (appState === 'mainMenu' || appState === 'missionSelect' || appState === 'duelLobby') openHash();
  });
  window.addEventListener('keydown', (e: KeyboardEvent) => {
    if (e.code !== 'F1') return;
    e.preventDefault(); // the browser's help page
    if (appState === 'gameplay') showPauseMenu();
    if (appState === 'paused') showControlsOverlay();
  });
}

void orientationPrompt;

// -----------------------------------------------------------------------------
// Free look (chase and external views): drag with the mouse (right button, or left when not
// flying with the mouse), scroll to zoom, or hold the arrow keys. The chase view eases back
// behind the aircraft a few seconds after you stop (src/render/cameraModes.ts).
// -----------------------------------------------------------------------------

const LOOK_RAD_PER_PX = 0.006;
const MAX_LOOK_PX_PER_EVENT = 120;
const LOOK_KEY_RAD_PER_SEC = 1.6;
/** One mouse-wheel notch (deltaY 100 px) = one zoom step (renderer.orbitCamera). */
const ZOOM_STEPS_PER_WHEEL_PX = 0.01;
/** 3D cockpit: head turn per pixel dragged, and field of view per zoom step (deg). */
const COCKPIT_LOOK_RAD_PER_PX = 0.0045;
const COCKPIT_ZOOM_DEG_PER_STEP = 4;
/** Settings -> Controls: camera look and zoom. */
let cameraSettings: CameraSettings = { ...DEFAULT_CAMERA_SETTINGS };
function applyCameraSettings(c: CameraSettings): void {
  cameraSettings = { ...DEFAULT_CAMERA_SETTINGS, ...c };
  renderer?.setCameraOptions?.({ recenterSec: cameraSettings.recenterSec });
}
/** Wheel delta to zoom steps (+ = out), by the zoom speed; lines and pages count as notches. */
function wheelZoomSteps(e: WheelEvent): number {
  const px = e.deltaMode === 1 ? e.deltaY * 33 : e.deltaMode === 2 ? e.deltaY * 100 : e.deltaY;
  // Trackpads send many small deltas, a wheel ~100 a notch; cap a single event at 3 notches.
  return Math.max(-3, Math.min(3, px * ZOOM_STEPS_PER_WHEEL_PX)) * cameraSettings.zoomSpeed;
}
const lookKeys = new Set<string>();

/** True if the key map uses this key for anything (then it is not a look key). */
function isBoundKey(code: string): boolean {
  if (!inputSystem) return false;
  const k = inputSystem.inputMap.data.keyboard;
  const axes = Object.values(k.axes).flatMap((a) => [a.negative, a.positive]);
  return [...axes, ...Object.values(k.buttons), ...Object.values(k.meta)].includes(code);
}

function wireFreeLook(): void {
  let dragging = false;
  // 3D cockpit: a press that doesn't move is a click on a control; one that moves turns the head.
  let pressX = 0;
  let pressY = 0;
  let pressMoved = false;
  let pressLeft = false;
  let swallowClick = false;
  window.addEventListener('pointerdown', (e: PointerEvent) => {
    if (appState !== 'gameplay' || e.pointerType === 'touch' || e.target !== renderCanvas) return;
    const mouseFlying = inputSystem?.inputMap.data.mouse.enabled ?? false;
    const pointerLocked = document.pointerLockElement !== null;
    if (e.button === 2 || (e.button === 0 && (!mouseFlying || (inCockpit3d() && !pointerLocked)))) dragging = true;
    pressX = e.clientX;
    pressY = e.clientY;
    pressMoved = false;
    pressLeft = e.button === 0;
    if (e.button === 1 && inCockpit3d()) {
      renderer.recenterCockpit();
      e.preventDefault();
    }
  });
  window.addEventListener('pointermove', (e: PointerEvent) => {
    if (Math.hypot(e.clientX - pressX, e.clientY - pressY) > 4) pressMoved = true;
    if (!dragging) {
      // Hover: name the cockpit control under the pointer.
      if (appState === 'gameplay' && inCockpit3d() && document.pointerLockElement === null && e.target === renderCanvas) {
        const r = renderer.cockpitPointer(e.clientX, e.clientY, false);
        if (r.hover) showCockpitTip(r.hover.label, e.clientX, e.clientY);
        else if (cockpitTip) cockpitTip.style.display = 'none';
      }
      return;
    }
    if (appState !== 'gameplay' || (e.buttons & 3) === 0) {
      dragging = false;
      return;
    }
    // Capped per event: browsers occasionally report a spurious huge jump in movementX/Y.
    const k = cameraSettings.lookSpeed;
    const mx = Math.max(-MAX_LOOK_PX_PER_EVENT, Math.min(MAX_LOOK_PX_PER_EVENT, e.movementX)) * k;
    const my = Math.max(-MAX_LOOK_PX_PER_EVENT, Math.min(MAX_LOOK_PX_PER_EVENT, e.movementY)) * k * (cameraSettings.invertY ? -1 : 1);
    if (inCockpit3d()) {
      // Head look: drag right looks right, drag down looks down (finer when zoomed in).
      if (!pressMoved) return;
      if (cockpitTip) cockpitTip.style.display = 'none';
      renderer.lookCockpit(-mx * COCKPIT_LOOK_RAD_PER_PX, -my * COCKPIT_LOOK_RAD_PER_PX, 0);
      return;
    }
    // Drag right: the view turns right (the camera swings round the aircraft's left); drag down: look down on it.
    renderer.orbitCamera(-mx * LOOK_RAD_PER_PX, my * LOOK_RAD_PER_PX, 0);
  });
  window.addEventListener('pointerup', (e: PointerEvent) => {
    dragging = false;
    // A drag to look round the cockpit is not a click (it must not start mouse flying either).
    if (appState === 'gameplay' && inCockpit3d() && pressLeft && pressMoved) swallowClick = true;
    if (appState !== 'gameplay' || !inCockpit3d() || !pressLeft || pressMoved || e.target !== renderCanvas || document.pointerLockElement !== null) return;
    const r = renderer.cockpitPointer(e.clientX, e.clientY, true);
    if (r.hover) {
      // A control took the click: don't let it also start mouse flying (pointer lock).
      swallowClick = true;
      showCockpitTip(r.hover.label, e.clientX, e.clientY);
      if (r.action) doCockpitAction(r.action);
      // The tooltip shows the new state once the aircraft has answered.
      setTimeout(() => {
        const r2 = renderer.cockpitPointer(e.clientX, e.clientY, false);
        if (r2.hover) showCockpitTip(r2.hover.label, e.clientX, e.clientY);
      }, 180);
    }
  });
  window.addEventListener(
    'click',
    (e) => {
      if (swallowClick) {
        swallowClick = false;
        e.stopPropagation();
      }
    },
    true
  );
  window.addEventListener('dblclick', (e) => {
    if (appState === 'gameplay' && inCockpit3d() && e.target === renderCanvas && !renderer.cockpitPointer(e.clientX, e.clientY, false).hover) renderer.recenterCockpit();
  });
  window.addEventListener('blur', () => {
    dragging = false;
    lookKeys.clear();
  });
  window.addEventListener('contextmenu', (e) => {
    if (appState === 'gameplay') e.preventDefault();
  });
  window.addEventListener(
    'wheel',
    (e: WheelEvent) => {
      if (appState !== 'gameplay') return;
      if (podView) return;
      const steps = wheelZoomSteps(e);
      if (inCockpit3d()) renderer.lookCockpit(0, 0, steps * COCKPIT_ZOOM_DEG_PER_STEP);
      else renderer.orbitCamera(0, 0, steps);
    },
    { passive: true }
  );
  window.addEventListener('keydown', (e: KeyboardEvent) => {
    if (e.code.startsWith('Arrow') && appState === 'gameplay' && !isBoundKey(e.code)) {
      lookKeys.add(e.code);
      e.preventDefault();
    }
  });
  window.addEventListener('keyup', (e: KeyboardEvent) => lookKeys.delete(e.code));
}

/** Arrow keys held: keep looking round. */
function tickLookKeys(dtSec: number): void {
  if (lookKeys.size === 0 || appState !== 'gameplay' || !renderer || podView) return;
  const r = LOOK_KEY_RAD_PER_SEC * dtSec * cameraSettings.lookSpeed;
  const yaw = (lookKeys.has('ArrowLeft') ? r : 0) - (lookKeys.has('ArrowRight') ? r : 0);
  const pitch = ((lookKeys.has('ArrowUp') ? -r : 0) + (lookKeys.has('ArrowDown') ? r : 0)) * (cameraSettings.invertY ? -1 : 1);
  if (inCockpit3d()) {
    if (yaw !== 0 || pitch !== 0) renderer.lookCockpit(yaw, -pitch, 0);
    return;
  }
  if (yaw !== 0 || pitch !== 0) renderer.orbitCamera(yaw, pitch, 0);
}

wireFreeLook();
wireGlobalListeners();
requestAnimationFrame(frame);
boot().catch((err) => {
  // Boot failure has no recovery path in this v1 shell; surface it loudly
  // rather than leaving a permanently-blank loading screen.
  console.error('Tejas Sim failed to boot:', err);
});

// Meta actions (camera cycle / menu toggle) are wired once inputSystem
// exists; PlayerInputSystem.onMetaAction fires regardless of appState, so
// the handler itself gates on 'gameplay'/'paused'.
function wireMetaActionsOnce(): void {
  if (!inputSystem) {
    setTimeout(wireMetaActionsOnce, 50);
    return;
  }
  inputSystem.onMetaAction((action, repeat) => {
    if (action === 'menuToggle') {
      if (appState === 'gameplay') showPauseMenu();
      else if (appState === 'paused') resumeFlight();
    } else if (action === 'lightsCycle' && appState === 'gameplay') {
      lightMode = (lightMode + 1) % LIGHT_MODES.length;
      flightOverlay?.message(`Lights: ${LIGHT_MODES[lightMode]!.name}`);
      pushCockpitAux();
    } else if (action === 'taxiGuide' && appState === 'gameplay') {
      toggleTaxiGuide();
    } else if ((action === 'radarRangeUp' || action === 'radarRangeDown') && appState === 'gameplay') {
      cycleRadarRange(action === 'radarRangeUp' ? 1 : -1);
    } else if (AUTOPILOT_KEYS.has(action) && appState === 'gameplay') {
      autopilotKey(action, repeat === true);
    } else if (action === 'podView' && appState === 'gameplay') {
      togglePodView();
    } else if (action === 'podPolarity' && appState === 'gameplay' && podView) {
      podPolarity = podPolarity === 1 ? 2 : 1;
      renderer.setThermalPolarity(podPolarity);
      pushPodDisplay();
    } else if (action === 'cameraCycle' && appState === 'gameplay') {
      // SceneRenderer.setCameraMode cycling is a small local rotation this
      // shell owns directly (module 08 exposes the setter, not a cycle
      // helper).
      cycleCameraMode();
    }
  });
}
wireMetaActionsOnce();

let lastServiceState = 0;

/**
 * Autopilot keys -> sim commands. A tap steps a bug by the small amount; holding the key repeats
 * it (every AP_REPEAT_INTERVAL_SEC) by the larger one: heading 1 / 5 deg, altitude 100 / 500 m,
 * vertical speed 1 / 2.5 m/s, speed 5 / 10 kt (or 2 / 5 m/s).
 */
const AUTOPILOT_KEYS = new Set<string>(['apToggle', 'atToggle', 'apHdgDown', 'apHdgUp', 'apAltDown', 'apAltUp', 'apVsDown', 'apVsUp', 'apSpdDown', 'apSpdUp']);
function autopilotKey(action: string, held: boolean): void {
  const post = (a: AutopilotAction): void => {
    simWorker.postMessage({ type: 'command', command: { kind: 'autopilot', action: a } } satisfies SimCommandMessage);
  };
  if (action === 'apToggle') return post({ type: 'toggleAp' });
  if (action === 'atToggle') return post({ type: 'toggleAt' });
  const sign = action.endsWith('Up') ? 1 : -1;
  const kt = currentSpeedUnit === SpeedUnit.Knots;
  if (action.startsWith('apHdg')) post({ type: 'adjust', target: 'hdg', delta: (sign * (held ? 5 : 1) * Math.PI) / 180 });
  else if (action.startsWith('apAlt')) post({ type: 'adjust', target: 'alt', delta: sign * (held ? 500 : 100) });
  else if (action.startsWith('apVs')) post({ type: 'adjust', target: 'vs', delta: sign * (held ? 2.5 : 1) });
  else if (action.startsWith('apSpd')) post({ type: 'adjust', target: 'spd', delta: sign * (kt ? (held ? 10 : 5) * 0.514444 : held ? 5 : 2) });
}

/** The player's gear lever and airbrake as of the latest snapshot (cockpit controls toggle them). */
let lastPlayerGearCmd = true;
let lastPlayerAirbrake = false;
/** The player as of the latest snapshot (for taxi guidance). */
const lastPlayer = { x: 0, y: 0, z: 0, speedMps: 0, onGround: false, valid: false };
// Dev: test scripts read where the player is (e.g. to start in the air over the same spot).
if (import.meta.env.DEV) (globalThis as { __player?: typeof lastPlayer }).__player = lastPlayer;
const taxiGraphs = new Map<string, TaxiGraph>();

/**
 * Taxi guidance (H): on the ground near a stand, a route to the runway in use (into the wind,
 * full length); elsewhere on the ground (after landing), a route to the nearest stand. H again clears.
 */
function toggleTaxiGuide(): void {
  if (hud.hasTaxiGuide()) {
    hud.setTaxiGuide(null);
    return;
  }
  if (!lastPlayer.valid || !currentMission) return;
  if (!lastPlayer.onGround || lastPlayer.speedMps > 40) {
    hud.setTaxiGuide({ message: 'TAXI GUIDE: ON THE GROUND ONLY' });
    return;
  }
  let best: AirportLayout | undefined;
  let bd = 6000;
  for (const a of currentMission.world.airports as readonly AirportLayout[]) {
    if (a.side === 'hostile') continue;
    const d = Math.hypot(a.referenceWorldX - lastPlayer.x, a.referenceWorldZ - lastPlayer.z);
    if (d < bd) {
      bd = d;
      best = a;
    }
  }
  if (!best) {
    hud.setTaxiGuide({ message: 'NO FRIENDLY AIRBASE HERE' });
    return;
  }
  let g = taxiGraphs.get(best.id);
  if (!g) {
    g = buildTaxiGraph(best);
    taxiGraphs.set(best.id, g);
  }
  const nearStand = g.stands.some((s) => Math.hypot(g!.nodes[s.node]![0] - lastPlayer.x, g!.nodes[s.node]![1] - lastPlayer.z) < 40);
  const wind = currentMission.weather.windWorldMps;
  const rwy = activeRunway(best, { x: wind.x, z: wind.z });
  const route = nearStand && rwy ? routeToRunway(g, best, lastPlayer.x, lastPlayer.z, rwy) : routeToStand(g, lastPlayer.x, lastPlayer.z);
  if (!route || route.points.length < 2) {
    hud.setTaxiGuide({ message: 'NO TAXI ROUTE FROM HERE' });
    return;
  }
  hud.setTaxiGuide({ points: route.points, groundY: best.elevationM, holdIndex: route.holdIndex, runwayId: route.runwayId, standNumber: route.standNumber });
}

const CAMERA_MODE_CYCLE = ['chase', 'cockpit3d', 'cockpit', 'external', 'flyby'] as const;
const CAMERA_MODE_NAMES: Record<(typeof CAMERA_MODE_CYCLE)[number], string> = {
  chase: 'Chase',
  cockpit3d: 'Cockpit',
  cockpit: 'HUD only',
  external: 'Orbit',
  flyby: 'Fly-by',
};
let cameraModeIndex = 0;
/** HUD only: the HUD is swapped for the helmet cues while glancing away (see frame()). */
let hudGlanceHidden = false;
/** Targeting pod picture showing (a camera mode outside the V cycle); the arrow keys slew the pod then. */
let podView = false;
let podPolarity: 1 | 2 = 1;
/** POD_FLAGS from the latest snapshot (is a pod carried?). */
let lastPodFlags = 0;
/** Sound volumes (Settings -> Audio). The browser's speech (the voice fallback) is not on the mix. */
function applyAudioVolumes(v: AudioVolumes): void {
  audioBus.setVolumes(v);
  voicePlayer.setSpeechVolume(v.master * v.voice);
  voicePlayer.setEnabled(v.voice > 0);
  radioPlayer.setEnabled(v.voice > 0);
}
/** In flight, from each snapshot: the RWR tones, the voice warnings, and the engine and wind. */
function updateFlightAudio(view: Float64Array, player: SnapshotEntityView | null, simSec: number, playerIndex: number): void {
  const dt = lastAudioSimSec < 0 ? 0 : Math.max(0, Math.min(0.1, simSec - lastAudioSimSec));
  lastAudioSimSec = simSec;
  const hb = HUD_BLOCK_START;
  const alive = player?.alive ?? false;
  rwrTones.update(view, hb, simSec);
  // Inside the jet: the 3D cockpit, the HUD-only view, or the targeting pod's picture.
  const inCockpit = podView || CAMERA_MODE_CYCLE[cameraModeIndex] === 'cockpit' || CAMERA_MODE_CYCLE[cameraModeIndex] === 'cockpit3d';
  // The warnings are still tracked outside, so going back in does not replay old ones.
  stepVoiceWarnings(voiceWarnings, {
    warningBits: view[hb + SnapshotHud.WARNING_BITS] ?? 0,
    apFlags: view[hb + SnapshotHud.AP_FLAGS] ?? 0,
    chaff: view[hb + SnapshotHud.CHAFF] ?? 0,
    flares: view[hb + SnapshotHud.FLARES] ?? 0,
    fuelKg: view[hb + SnapshotHud.FUEL_KG] ?? 0,
    alive,
  }, simSec, voiceSay);
  // The voice warnings (Betty: ANGLE OF ATTACK, PULL UP, ...) are heard in the cockpit only, not from
  // the chase, external or fly-by cameras; leaving the cockpit cuts off the line playing.
  if (inCockpit) {
    if (voiceSay.length) voicePlayer.say(voiceSay);
  } else if (bettyWasInCockpit) {
    voicePlayer.silence();
  }
  bettyWasInCockpit = inCockpit;
  // Multi-engine aircraft: each engine's N1 and reverser (0 on the fighters, which ignore them).
  unpackEngines(playerIndex >= 0 ? view[entityFieldOffset(playerIndex, SnapshotEntity.ENGINES)] ?? 0 : 0, audioN1, audioRev);
  ambience.update({
    alive,
    throttle: player?.throttle ?? 0,
    afterburner: player?.afterburnerOn ?? false,
    fuelKg: player?.fuelKg ?? 0,
    iasMps: view[hb + SnapshotHud.IAS_MPS] ?? 0,
    gearPos: view[hb + SnapshotHud.GEAR_POS] ?? 0,
    airbrake: lastPlayerAirbrake,
    inCockpit,
    engineN1: audioN1,
    engineRev: audioRev,
  }, dt);
}
function applyCentreHud(): void {
  hud?.setCentreHud(centreHudOutside || (!podView && CAMERA_MODE_CYCLE[cameraModeIndex] === 'cockpit'));
}
/** Bombing aiming help: the HUD's cues, and the release tone (off with 'off'). */
function applyAimingHelp(level: AimingHelp): void {
  hud?.setAimingHelp(level);
  releaseTone.setEnabled(level !== AimingHelp.Off);
}
function pushWeaponKeys(): void {
  pushActionKeys();
  if (!hud || !inputSystem) return;
  const b = inputSystem.inputMap.data.keyboard.buttons;
  hud.setWeaponKeys({ target: keyLabel(b.cycleTarget), launch: keyLabel(b.launch) });
}
function pushPodDisplay(): void {
  const b = inputSystem.inputMap.data.keyboard.buttons;
  const m = inputSystem.inputMap.data.keyboard.meta;
  hud.setPodDisplay(podPolarity, { track: keyLabel(b.podTrack), zoom: keyLabel(b.podZoom), laser: keyLabel(b.laser), view: keyLabel(m.podView) });
}
function togglePodView(): void {
  if (!podView && !(lastPodFlags & PodFlag.Carried)) {
    flightOverlay?.message('No targeting pod fitted');
    return;
  }
  podView = !podView;
  if (podView) {
    renderer.setCameraMode(CameraMode.Tgp);
    hud.setOverlayMode('pod');
    pushPodDisplay();
    hideCockpitTip();
  } else {
    const m = CAMERA_MODE_CYCLE[cameraModeIndex]!;
    renderer.setCameraMode(m);
    hud.setOverlayMode(m === 'cockpit3d' ? 'helmet' : 'full');
    applyCentreHud();
  }
}
function cycleRadarRange(dir: 1 | -1): void {
  hud.cycleRadarRange(dir);
  radarRangeChangeCount += 1;
}

function cycleCameraMode(): void {
  cameraChangeCount += 1;
  if (podView) {
    togglePodView();
    return;
  }
  cameraModeIndex = (cameraModeIndex + 1) % CAMERA_MODE_CYCLE.length;
  const m = CAMERA_MODE_CYCLE[cameraModeIndex]!;
  renderer.setCameraMode(m);
  hud.setOverlayMode(m === 'cockpit3d' ? 'helmet' : 'full');
  applyCentreHud();
  if (m === 'cockpit3d') pushCockpitAux();
  else hideCockpitTip();
  flightOverlay?.message(`View: ${CAMERA_MODE_NAMES[m]}`);
}
const inCockpit3d = (): boolean => CAMERA_MODE_CYCLE[cameraModeIndex] === 'cockpit3d';

// -----------------------------------------------------------------------------
// 3D cockpit: clickable controls (a tooltip names the control under the pointer), and what they
// do to the aircraft (src/render/cockpit handles its own display pages itself).
// -----------------------------------------------------------------------------

/** The cockpit's aux state: things the sim doesn't carry (master arm, light mode, bases, loadout). */
function pushCockpitAux(): void {
  if (!renderer) return;
  const airports = (currentMission?.world.airports ?? []) as readonly AirportLayout[];
  const friendly = airports.filter((a) => a.side !== 'hostile');
  const home = friendly[0];
  renderer.setCockpitAux({
    masterArm,
    lightMode: LIGHT_MODES[lightMode]?.name ?? '',
    speedUnit: currentSpeedUnit,
    ...(home
      ? { homeBase: { name: home.name, x: home.referenceWorldX, z: home.referenceWorldZ, elevationM: home.elevationM, runways: home.runways.map((r) => r.id).join('/') } }
      : {}),
    bases: airports.map((a) => ({ name: a.name, x: a.referenceWorldX, z: a.referenceWorldZ, hostile: a.side === 'hostile' })),
    ...(currentMission ? { missionName: currentMission.name } : {}),
  });
}

function applyCockpitPulses(): void {
  const p = cockpitPulse;
  // Edge-triggered inputs: pressed for one frame, released the next.
  if (p.cycleWeapon > 0) pilotInputsScratch.cycleWeapon = p.cycleWeapon-- > 1;
  if (p.cycleTarget > 0) pilotInputsScratch.cycleTarget = p.cycleTarget-- > 1;
  if (p.radarModeCycle > 0) pilotInputsScratch.radarModeCycle = p.radarModeCycle-- > 1;
  if (p.flare > 0) pilotInputsScratch.dispenseFlare = p.flare-- > 1;
  if (p.chaff > 0) pilotInputsScratch.dispenseChaff = p.chaff-- > 1;
  if (p.airdrop > 0) pilotInputsScratch.airdropRelease = p.airdrop-- > 1;
  // Level inputs: held for a few frames.
  if (p.jettisonTanks > 0) {
    p.jettisonTanks--;
    pilotInputsScratch.jettisonTanks = true;
  }
  if (p.requestService > 0) {
    p.requestService--;
    pilotInputsScratch.requestService = true;
  }
}

/** Carries out a cockpit control's action, as the matching key would. */
function doCockpitAction(a: CockpitAction): void {
  switch (a.kind) {
    case 'gear': {
      const down = lastPlayerGearCmd;
      inputSystem.setGearDown(!down);
      break;
    }
    case 'airbrake':
      inputSystem.setAirbrake(!lastPlayerAirbrake);
      break;
    case 'lights':
      lightMode = (lightMode + 1) % LIGHT_MODES.length;
      flightOverlay?.message(`Lights: ${LIGHT_MODES[lightMode]!.name}`);
      break;
    case 'masterArm':
      masterArm = !masterArm;
      flightOverlay?.message(masterArm ? 'Master arm: ARM' : 'Master arm: SAFE');
      break;
    case 'jettison':
      cockpitPulse.jettisonTanks = 3;
      break;
    case 'autopilot':
      simWorker.postMessage({ type: 'command', command: { kind: 'autopilot', action: a.action } } satisfies SimCommandMessage);
      break;
    case 'cycleWeapon':
      cockpitPulse.cycleWeapon = 2;
      break;
    case 'cycleTarget':
      cockpitPulse.cycleTarget = 2;
      break;
    case 'radarMode':
      cockpitPulse.radarModeCycle = 2;
      break;
    case 'radarRange':
      cycleRadarRange(a.dir);
      break;
    case 'taxiGuide':
      toggleTaxiGuide();
      break;
    case 'service':
      cockpitPulse.requestService = 20;
      break;
  }
  pushCockpitAux();
}

/** The selected weapon on its on-screen button, by WeaponKindCode. */
const WEAPON_SHORT: readonly string[] = ['GUN', 'IR MISSILE', 'RADAR MISSILE', 'BOMB', 'ROCKETS', 'GUIDED BOMB', 'AGM', 'ARM'];

/** An on-screen button (src/ui/actionBar.ts): does what its key does. */
function doBarAction(id: ActionId): void {
  if (appState !== 'gameplay') return;
  switch (id) {
    case 'camera':
      cycleCameraMode();
      return;
    case 'radarMode':
      return doCockpitAction({ kind: 'radarMode' });
    case 'radarRangeDown':
      return doCockpitAction({ kind: 'radarRange', dir: -1 });
    case 'radarRangeUp':
      return doCockpitAction({ kind: 'radarRange', dir: 1 });
    case 'target':
      return doCockpitAction({ kind: 'cycleTarget' });
    case 'weapon':
      return doCockpitAction({ kind: 'cycleWeapon' });
    case 'flare':
      cockpitPulse.flare = 2;
      return;
    case 'chaff':
      cockpitPulse.chaff = 2;
      return;
    case 'gear':
      return doCockpitAction({ kind: 'gear' });
    case 'airbrake':
      return doCockpitAction({ kind: 'airbrake' });
    case 'flapsUp':
      inputSystem.stepFlaps(-1);
      return;
    case 'flapsDown':
      inputSystem.stepFlaps(1);
      return;
    case 'taxi':
      return doCockpitAction({ kind: 'taxiGuide' });
    case 'ramp':
      inputSystem.setRampOpen(!inputSystem.isRampOpen());
      return;
    case 'drop':
      cockpitPulse.airdrop = 2;
      return;
    case 'dump':
      inputSystem.setFuelDump(!inputSystem.isFuelDumpOn());
      return;
  }
}

/** The keys on the on-screen buttons, from the live key map. */
function pushActionKeys(): void {
  if (!actionBar || !inputSystem) return;
  const k = inputSystem.inputMap.data.keyboard;
  actionBar.setKeys({
    camera: keyLabel(k.meta.cameraCycle),
    radarMode: keyLabel(k.buttons.radarMode),
    radarRangeDown: keyLabel(k.meta.radarRangeDown),
    radarRangeUp: keyLabel(k.meta.radarRangeUp),
    target: keyLabel(k.buttons.cycleTarget),
    weapon: keyLabel(k.buttons.cycleWeapon),
    flare: keyLabel(k.buttons.flare),
    chaff: keyLabel(k.buttons.chaff),
    gear: keyLabel(k.buttons.gearToggle),
    airbrake: keyLabel(k.buttons.airbrakeToggle),
    flapsUp: keyLabel(k.buttons.flapsUp),
    flapsDown: keyLabel(k.buttons.flapsDown),
    taxi: keyLabel(k.meta.taxiGuide),
    ramp: keyLabel(k.buttons.rampToggle),
    drop: keyLabel(k.buttons.launch),
    dump: keyLabel(k.buttons.fuelDump),
  });
}

/** A lesson prompt's {control} -> the key, as a {key} marker for the hint. */
function promptKeyText(text: string): string {
  const k = inputSystem.inputMap.data.keyboard;
  const keys: Record<PromptControl, string> = {
    throttleUp: keyLabel(k.axes.throttle.positive),
    throttleDown: keyLabel(k.axes.throttle.negative),
    afterburner: keyLabel(k.buttons.afterburner),
    noseUp: keyLabel(k.axes.pitch.positive),
    noseDown: keyLabel(k.axes.pitch.negative),
    rollLeft: keyLabel(k.axes.roll.negative),
    rollRight: keyLabel(k.axes.roll.positive),
    gear: keyLabel(k.buttons.gearToggle),
    airbrake: keyLabel(k.buttons.airbrakeToggle),
    brakes: keyLabel(k.buttons.brakes),
    camera: keyLabel(k.meta.cameraCycle),
    radarMode: keyLabel(k.buttons.radarMode),
    radarRange: '',
    target: keyLabel(k.buttons.cycleTarget),
    weapon: keyLabel(k.buttons.cycleWeapon),
    launch: keyLabel(k.buttons.launch),
    trigger: keyLabel(k.buttons.trigger),
    flare: keyLabel(k.buttons.flare),
    ramp: keyLabel(k.buttons.rampToggle),
    drop: keyLabel(k.buttons.launch),
    fuelDump: keyLabel(k.buttons.fuelDump),
  };
  return text.replace(/\{(\w+)\}/g, (all, id: string) => {
    if (id === 'radarRange') return `{${keyLabel(k.meta.radarRangeDown)}} / {${keyLabel(k.meta.radarRangeUp)}}`;
    const key = keys[id as PromptControl];
    return key ? `{${key}}` : all;
  });
}

/** The on-screen buttons a prompt's controls light up. */
const PROMPT_BUTTONS: Partial<Record<PromptControl, readonly ActionId[]>> = {
  gear: ['gear'],
  airbrake: ['airbrake'],
  brakes: ['airbrake'],
  camera: ['camera'],
  radarMode: ['radarMode'],
  radarRange: ['radarRangeDown', 'radarRangeUp'],
  target: ['target'],
  weapon: ['weapon'],
  flare: ['flare'],
  ramp: ['ramp'],
  drop: ['drop'],
  fuelDump: ['dump'],
};

let cockpitTip: HTMLDivElement | null = null;
function showCockpitTip(label: string, x: number, y: number): void {
  if (!cockpitTip) {
    cockpitTip = document.createElement('div');
    cockpitTip.style.cssText =
      'position:fixed;z-index:30;pointer-events:none;padding:3px 8px;font:12px/1.35 system-ui,sans-serif;color:#e8f0f4;background:rgba(10,14,18,0.82);border:1px solid rgba(160,190,210,0.35);border-radius:3px;white-space:nowrap;';
    document.body.appendChild(cockpitTip);
  }
  cockpitTip.textContent = label;
  cockpitTip.style.left = `${x + 14}px`;
  cockpitTip.style.top = `${y + 16}px`;
  cockpitTip.style.display = 'block';
}
function hideCockpitTip(): void {
  if (cockpitTip) cockpitTip.style.display = 'none';
  renderer?.cockpitPointer(null, 0, false);
}
