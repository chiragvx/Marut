// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest';
import { createMainMenu } from '../../src/ui/mainMenu';
import { createPauseMenu } from '../../src/ui/pauseMenu';
import { createDebriefScreen, outcomeTitle } from '../../src/ui/debrief';
import { createLoadingScreen } from '../../src/ui/loadingScreen';
import { createSettingsScreen } from '../../src/ui/settings';
import { createFreeFlightSetup, DEFAULT_FREE_FLIGHT } from '../../src/ui/freeFlight';
import { createBriefing, createMissionList } from '../../src/ui/missions';
import { createLoadoutEditor, describeFit, selectionFit, takeoffWeight } from '../../src/ui/loadoutEditor';
import { createControlsScreen } from '../../src/ui/controls';
import { menuKeys } from '../../src/ui/kit';
import type { DebriefStats, SettingsState } from '../../src/contracts/ui';
import { tejasDefinition } from '../../src/aircraft';
import { BASES, MISSIONS, PLAYABLE_MISSIONS, missionKind, missionLocked, playableMissions } from '../../src/core/missions/catalogue';

function makeContainer(): HTMLElement {
  const el = document.createElement('div');
  document.body.appendChild(el);
  return el;
}

const noop = (): void => {};
const click = (root: ParentNode, sel: string): void => {
  const el = root.querySelector(sel) as HTMLElement | null;
  if (!el) throw new Error(`no element ${sel}`);
  el.dispatchEvent(new Event('click', { bubbles: true }));
};
const change = (el: HTMLInputElement | HTMLSelectElement, value: string | boolean, type = 'change'): void => {
  if (typeof value === 'boolean') (el as HTMLInputElement).checked = value;
  else el.value = value;
  el.dispatchEvent(new Event(type, { bubbles: true }));
};

const settingsInitial = (): SettingsState => ({
  qualityOverride: 'auto',
  detectedTier: 'medium',
  keyBindings: [],
  mouseSensitivityMultiplier: 1,
  invertPitch: false,
  speedUnit: 'ms',
  alphaLimiterEnabled: true,
});

const stats = (over: Partial<DebriefStats> = {}): DebriefStats => ({
  missionId: 'm1',
  outcome: 'success',
  durationSec: 125,
  kills: 2,
  deaths: 0,
  shotsFiredGun: 10,
  shotsHitGun: 4,
  missilesFired: 2,
  missilesHit: 1,
  objectivesCompleted: ['obj1'],
  objectivesTotal: 1,
  ...over,
});

const menuOptions = { missionsDone: 0, missionsTotal: 3, qualityLabel: 'High' };
const menuCallbacks = { onFreeFlight: noop, onMissions: noop, onSettings: noop, onControls: noop };

describe('screen factories: mount / destroy contract', () => {
  const cases: [string, (c: HTMLElement) => { destroy(): void }][] = [
    ['main menu', (c) => createMainMenu(c, menuOptions, menuCallbacks)],
    ['pause menu', (c) => createPauseMenu(c, { onResume: noop, onRestart: noop, onQuitToMenu: noop, onOpenSettings: noop })],
    ['debrief', (c) => createDebriefScreen(c, stats(), { onReplay: noop, onMissionSelect: noop, onMainMenu: noop })],
    ['loading', (c) => createLoadingScreen(c)],
    ['settings', (c) => createSettingsScreen(c, settingsInitial(), { onChange: noop, onRebindStart: noop, onResetDefaults: noop, onBack: noop })],
    ['free flight', (c) => createFreeFlightSetup(c, { bases: BASES, def: tejasDefinition, setup: DEFAULT_FREE_FLIGHT }, { onFly: noop, onBack: noop })],
    ['missions', (c) => createMissionList(c, { missions: MISSIONS, bases: BASES, progress: {} }, { onSelect: noop, onBack: noop })],
    ['controls', (c) => createControlsScreen(c, [{ title: 'Fly', rows: [{ keys: ['W'], label: 'Nose down' }] }], { onBack: noop })],
  ];
  for (const [name, make] of cases) {
    it(`${name} appends one root element and destroy() is idempotent`, () => {
      const container = makeContainer();
      const handle = make(container);
      expect(container.children.length).toBe(1);
      handle.destroy();
      handle.destroy();
      expect(container.children.length).toBe(0);
    });
  }
});

describe('main menu', () => {
  it('Free Flight, Missions, Settings and Controls each call their handler', () => {
    const container = makeContainer();
    const cb = { onFreeFlight: vi.fn(), onMissions: vi.fn(), onSettings: vi.fn(), onControls: vi.fn() };
    createMainMenu(container, menuOptions, cb);
    for (const [sel, fn] of [['free-flight', cb.onFreeFlight], ['missions', cb.onMissions], ['settings', cb.onSettings], ['controls', cb.onControls]] as const) {
      click(container, `[data-action="${sel}"]`);
      expect(fn).toHaveBeenCalledTimes(1);
    }
  });

  it('shows Continue only once there is a last flight', () => {
    const a = makeContainer();
    createMainMenu(a, menuOptions, menuCallbacks);
    expect(a.querySelector('[data-action="continue"]')).toBeNull();
    const b = makeContainer();
    const onContinue = vi.fn();
    createMainMenu(b, { ...menuOptions, continueLabel: 'Free Flight · INS Hansa' }, { ...menuCallbacks, onContinue });
    click(b, '[data-action="continue"]');
    expect(onContinue).toHaveBeenCalledTimes(1);
  });

  it('leads with Dogfight now for a new pilot, and after Continue once there is a last flight', () => {
    const onDogfight = vi.fn();
    const a = makeContainer();
    createMainMenu(a, { ...menuOptions, newPilot: true }, { ...menuCallbacks, onTraining: noop, onDogfight });
    const actions = (c: HTMLElement): (string | null)[] => Array.from(c.querySelectorAll('[data-action]')).map((b) => b.getAttribute('data-action'));
    expect(actions(a).slice(0, 2)).toEqual(['dogfight', 'training']);
    click(a, '[data-action="dogfight"]');
    expect(onDogfight).toHaveBeenCalledTimes(1);
    const b = makeContainer();
    createMainMenu(b, { ...menuOptions, continueLabel: 'Free Flight' }, { ...menuCallbacks, onContinue: noop, onDogfight });
    expect(actions(b).slice(0, 2)).toEqual(['continue', 'dogfight']);
  });

  it('offers a duel with a friend only when there is a match server', () => {
    const onFriendDuel = vi.fn();
    const a = makeContainer();
    createMainMenu(a, menuOptions, menuCallbacks);
    expect(a.querySelector('[data-action="friend-duel"]')).toBeNull();
    const b = makeContainer();
    createMainMenu(b, menuOptions, { ...menuCallbacks, onFriendDuel });
    click(b, '[data-action="friend-duel"]');
    expect(onFriendDuel).toHaveBeenCalledTimes(1);
  });

  it('says feedback is coming soon while there is no form', () => {
    const container = makeContainer();
    createMainMenu(container, menuOptions, menuCallbacks);
    expect(container.textContent).toContain('Feedback (coming soon)');
    expect(container.querySelector('a[href]')).toBeNull();
  });
});

describe('menu keys', () => {
  it('Escape goes back and never reaches the flight controls', () => {
    document.body.replaceChildren(); // menus from earlier tests
    const container = makeContainer();
    const onBack = vi.fn();
    const flight = vi.fn();
    window.addEventListener('keydown', flight);
    const root = container.appendChild(document.createElement('div'));
    root.appendChild(document.createElement('button'));
    const release = menuKeys(root, onBack);
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', cancelable: true }));
    expect(onBack).toHaveBeenCalledTimes(1);
    expect(flight).not.toHaveBeenCalled();
    // Enter keeps its default (it activates the focused button) but is hidden from the flight controls.
    const enter = new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', cancelable: true });
    window.dispatchEvent(enter);
    expect(enter.defaultPrevented).toBe(false);
    expect(flight).not.toHaveBeenCalled();
    release();
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape' }));
    expect(flight).toHaveBeenCalledTimes(1);
    window.removeEventListener('keydown', flight);
  });
});

describe('settings', () => {
  it('rebind click fires onRebindStart, setCapturedKey commits and fires onChange once', () => {
    const container = makeContainer();
    const onRebindStart = vi.fn();
    const onChange = vi.fn();
    const handle = createSettingsScreen(container, settingsInitial(), { onChange, onRebindStart, onResetDefaults: noop, onBack: noop });
    click(container, '[data-action="rebind"][data-binding-action="pitchUp"]');
    expect(onRebindStart).toHaveBeenCalledWith('pitchUp');
    handle.setCapturedKey('pitchUp', 'KeyT');
    expect(onChange).toHaveBeenCalledTimes(1);
    expect((onChange.mock.calls[0]![0] as SettingsState).keyBindings).toContainEqual({ action: 'pitchUp', code: 'KeyT' });
    expect(container.querySelector('[data-binding-action="pitchUp"]')!.parentElement!.textContent).toContain('T');
  });

  it('speed unit, AoA limiter, mouse, hints and aiming help report through onChange', () => {
    const container = makeContainer();
    const onChange = vi.fn();
    createSettingsScreen(container, settingsInitial(), { onChange, onRebindStart: noop, onResetDefaults: noop, onBack: noop });
    const last = (): SettingsState => onChange.mock.calls[onChange.mock.calls.length - 1]![0] as SettingsState;

    const unit = container.querySelector('[data-action="speed-unit"]') as HTMLSelectElement;
    expect(unit.value).toBe('ms');
    change(unit, 'kt');
    expect(last().speedUnit).toBe('kt');

    const aoa = container.querySelector('[data-role="alpha-limiter"]') as HTMLInputElement;
    expect(aoa.checked).toBe(true);
    change(aoa, false);
    expect(last().alphaLimiterEnabled).toBe(false);

    change(container.querySelector('[data-role="mouse-enabled"]') as HTMLInputElement, true);
    expect(last().mouseEnabled).toBe(true);
    change(container.querySelector('[data-role="mouse-sensitivity"]') as HTMLInputElement, '2');
    expect(last().mouseSensitivityMultiplier).toBe(2);
    change(container.querySelector('[data-role="invert-pitch"]') as HTMLInputElement, true);
    expect(last().invertPitch).toBe(true);
    change(container.querySelector('[data-role="hints"]') as HTMLInputElement, false);
    expect(last().hintsEnabled).toBe(false);

    const aiming = container.querySelector('[data-action="aiming-help"]') as HTMLSelectElement;
    expect(aiming.value).toBe('cues');
    change(aiming, 'full');
    expect(last().aimingHelp).toBe('full');
  });

  it('shows keys by name, not by code', () => {
    const container = makeContainer();
    createSettingsScreen(container, { ...settingsInitial(), keyBindings: [{ action: 'afterburner', code: 'ShiftLeft' }] }, { onChange: noop, onRebindStart: noop, onResetDefaults: noop, onBack: noop });
    expect(container.querySelector('[data-binding-action="afterburner"]')!.parentElement!.textContent).toContain('Shift');
    expect(container.textContent).not.toContain('ShiftLeft');
  });
});

describe('free flight setup', () => {
  it('flies with the chosen base, start, time and weather', () => {
    const container = makeContainer();
    const onFly = vi.fn();
    createFreeFlightSetup(container, { bases: BASES, def: tejasDefinition, setup: DEFAULT_FREE_FLIGHT }, { onFly, onBack: noop });
    click(container, '[data-base="bathinda"]');
    click(container, '[data-role="start"] [data-value="air"]');
    change(container.querySelector('[data-role="time"]') as HTMLInputElement, '18.25', 'input');
    expect(container.querySelector('[data-role="time-value"]')!.textContent).toBe('18:15');
    click(container, '[data-role="weather"] [data-value="rain"]');
    click(container, '[data-action="fly"]');
    expect(onFly).toHaveBeenCalledWith({ baseId: 'bathinda', start: 'air', timeOfDayH: 18.25, weather: 'rain', loadout: {} });
  });
});

describe('loadout editor', () => {
  const pick = (container: HTMLElement, station: string, value: string): void => {
    (container.querySelector(`[data-role="hardpoints"] [data-station="${station}"]`) as Element).dispatchEvent(new MouseEvent('click', { bubbles: true }));
    click(container, `[data-role="picker"] [data-store="${value}"]`);
  };
  const stores = (container: HTMLElement): string[] => Array.from(container.querySelectorAll('[data-role="picker"] [data-store]')).map((b) => b.getAttribute('data-store')!);

  it('offers the mission fits as presets, and every station on the drawing, the targeting pod included', () => {
    const container = makeContainer();
    createLoadoutEditor(container, tejasDefinition, { presetId: 'cap' }, { onDone: noop, onCancel: noop });
    expect(Array.from(container.querySelectorAll('[data-preset]')).map((b) => b.getAttribute('data-preset'))).toEqual(['cap', 'precision', 'lowlevel', 'sead', 'runway-denial', 'cas', 'clean']);
    const shown = Array.from(container.querySelectorAll('[data-role="hardpoints"] [data-station]')).map((g) => g.getAttribute('data-station'));
    expect(shown).toEqual(['wing-outer-r', 'wing-mid-r', 'wing-inner-r', 'centreline', 'intake-pod', 'wing-inner-l', 'wing-mid-l', 'wing-outer-l']);
    pick(container, 'intake-pod', 'litening:1');
    expect(container.querySelector('[data-role="picker"] [data-store="litening:1"]')!.getAttribute('aria-checked')).toBe('true');
  });

  it('mirrors a change to the other wing and turns a preset into a custom fit', () => {
    const container = makeContainer();
    const onDone = vi.fn();
    createLoadoutEditor(container, tejasDefinition, { presetId: 'cap' }, { onDone, onCancel: noop });
    (container.querySelector('[data-role="hardpoints"] [data-station="wing-outer-l"]') as Element).dispatchEvent(new MouseEvent('click', { bubbles: true }));
    // Only what the outboard pylon carries.
    expect(stores(container)).toEqual(['', 'asraam:1', 'asraam:2', 'python-5:1', 'python-5:2', 'r-73:1', 'r-73:2', 'derby:1', 'derby:2', 'el-l-8222:1']);
    pick(container, 'wing-outer-l', 'r-73:2');
    click(container, '[data-action="done"]');
    const sel = onDone.mock.calls[0]![0];
    expect(sel.presetId).toBeUndefined();
    expect(sel.fit['wing-outer-l']).toEqual({ store: 'r-73', count: 2 });
    expect(sel.fit['wing-outer-r']).toEqual({ store: 'r-73', count: 2 });
  });

  it('with mirroring off, changes one side only; a matching fit returns to its preset', () => {
    const container = makeContainer();
    const onDone = vi.fn();
    createLoadoutEditor(container, tejasDefinition, { presetId: 'cap' }, { onDone, onCancel: noop });
    change(container.querySelector('[data-role="mirror"]') as HTMLInputElement, false);
    pick(container, 'wing-inner-l', '');
    (container.querySelector('[data-role="hardpoints"] [data-station="wing-inner-r"]') as Element).dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(container.querySelector('[data-role="picker"] [aria-checked="true"]')!.getAttribute('data-store')).toBe('tank-1200l:1');
    pick(container, 'wing-inner-l', 'tank-1200l:1');
    click(container, '[data-action="done"]');
    expect(onDone.mock.calls[0]![0]).toEqual({ presetId: 'cap' });
  });

  it('offers the jammer pod on the left outboard pylon only, never mirrored, and the 800 L tank on the mid pylons', () => {
    const container = makeContainer();
    const onDone = vi.fn();
    createLoadoutEditor(container, tejasDefinition, { presetId: 'cap' }, { onDone, onCancel: noop });
    (container.querySelector('[data-role="hardpoints"] [data-station="wing-outer-r"]') as Element).dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(stores(container)).not.toContain('el-l-8222:1');
    pick(container, 'wing-outer-l', 'el-l-8222:1');
    (container.querySelector('[data-role="hardpoints"] [data-station="wing-mid-l"]') as Element).dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(stores(container)).toContain('tank-800l:1');
    pick(container, 'wing-mid-l', 'tank-800l:1');
    click(container, '[data-action="done"]');
    const fit = onDone.mock.calls[0]![0].fit;
    expect(fit['wing-outer-l']).toEqual({ store: 'el-l-8222', count: 1 });
    expect(fit['wing-outer-r']?.store).not.toBe('el-l-8222');
    expect(fit['wing-mid-l']).toEqual({ store: 'tank-800l', count: 1 });
    expect(fit['wing-mid-r']).toEqual({ store: 'tank-800l', count: 1 });
  });

  it('shows the take-off weight against MTOW, lets the jet be overloaded, and returns the fuel taken', () => {
    const container = makeContainer();
    const onDone = vi.fn();
    createLoadoutEditor(container, tejasDefinition, { presetId: 'clean' }, { onDone, onCancel: noop });
    const box = container.querySelector('[data-role="weight-box"]')!;
    expect(box.classList.contains('is-over')).toBe(false);
    // Every tank and four ASRAAMs, mirrored: over MTOW, and still allowed.
    pick(container, 'wing-inner-l', 'tank-1200l:1');
    pick(container, 'wing-mid-l', 'tank-800l:1');
    pick(container, 'centreline', 'tank-725l:1');
    pick(container, 'wing-outer-l', 'asraam:2');
    const w = takeoffWeight(tejasDefinition, selectionFit(tejasDefinition, { fit: { 'wing-outer-l': { store: 'asraam', count: 2 }, 'wing-outer-r': { store: 'asraam', count: 2 }, 'wing-inner-l': { store: 'tank-1200l', count: 1 }, 'wing-inner-r': { store: 'tank-1200l', count: 1 }, 'wing-mid-l': { store: 'tank-800l', count: 1 }, 'wing-mid-r': { store: 'tank-800l', count: 1 }, centreline: { store: 'tank-725l', count: 1 } } }));
    expect(w.overKg).toBeGreaterThan(0);
    expect(box.classList.contains('is-over')).toBe(true);
    expect(container.querySelector('[data-role="overweight"]')!.textContent).toContain('Over MTOW by');
    // Less fuel: lighter.
    const fuel = container.querySelector('[data-role="fuel"]') as HTMLInputElement;
    fuel.value = '50';
    fuel.dispatchEvent(new Event('input', { bubbles: true }));
    expect(container.querySelector('[data-role="fuel-value"]')!.textContent).toContain('50%');
    click(container, '[data-action="done"]');
    expect(onDone.mock.calls[0]![0].fuelFrac).toBe(0.5);
    expect(onDone.mock.calls[0]![0].fit.centreline).toEqual({ store: 'tank-725l', count: 1 });
  });

  it('weighs a fit: empty + fuel taken + stores', () => {
    const clean = takeoffWeight(tejasDefinition, {}, 1);
    expect(clean.kg).toBe(tejasDefinition.emptyMassKg + tejasDefinition.maxFuelKg);
    expect(clean.mtowKg).toBe(13500);
    expect(clean.overKg).toBe(0);
    expect(takeoffWeight(tejasDefinition, {}, 0.5).kg).toBeCloseTo(tejasDefinition.emptyMassKg + tejasDefinition.maxFuelKg / 2);
  });

  it('describes a fit in words', () => {
    expect(describeFit(selectionFit(tejasDefinition, { presetId: 'cap' }))).toBe('4× ASRAAM, 2× Astra Mk1, 2× 1200 L tank');
    expect(describeFit(selectionFit(tejasDefinition, { presetId: 'clean' }))).toBe('Gun only');
  });
});

describe('missions and briefing', () => {
  it('a mission card opens its briefing; Start passes difficulty and loadout', () => {
    const container = makeContainer();
    const onSelect = vi.fn();
    createMissionList(container, { missions: MISSIONS, bases: BASES, progress: { 'border-duel': { completed: true, bestSec: 252 } } }, { onSelect, onBack: noop });
    expect(container.textContent).toContain('Done · 4:12');
    click(container, '[data-mission="border-duel"]');
    expect(onSelect).toHaveBeenCalledWith('border-duel');

    const b = makeContainer();
    const onStart = vi.fn();
    createBriefing(b, { entry: MISSIONS.find((m) => m.id === 'border-duel')!, base: BASES.find((x) => x.id === 'bathinda'), index: 0, def: tejasDefinition, difficulty: 'veteran', loadout: {}, keys: { target: 'T', launch: 'Enter', weapon: 'Tab', gun: 'Space' } }, { onStart, onBack: noop });
    click(b, '[data-role="difficulty"] [data-value="ace"]');
    click(b, '[data-action="start"]');
    expect(onStart).toHaveBeenCalledWith('ace', {});
  });
});

describe('pause and debrief', () => {
  it('Exit asks first; Stay goes back, Exit to menu exits', () => {
    const container = makeContainer();
    const onQuitToMenu = vi.fn();
    createPauseMenu(container, { onResume: noop, onRestart: noop, onQuitToMenu, onOpenSettings: noop });
    click(container, '[data-action="quit"]');
    expect(onQuitToMenu).not.toHaveBeenCalled();
    click(container, '[data-action="confirm-no"]');
    expect(container.querySelector('[data-action="confirm-yes"]')).toBeNull();
    click(container, '[data-action="quit"]');
    click(container, '[data-action="confirm-yes"]');
    expect(onQuitToMenu).toHaveBeenCalledTimes(1);
  });

  it('names the outcome and offers the next mission after a win', () => {
    expect(outcomeTitle(stats(), false)).toBe('Mission complete');
    expect(outcomeTitle(stats({ outcome: 'failure', deaths: 1 }), false)).toBe('Shot down');
    expect(outcomeTitle(stats({ outcome: 'failure', deaths: 0 }), true)).toBe('Crashed');
    const container = makeContainer();
    const onNext = vi.fn();
    createDebriefScreen(container, stats(), { onReplay: noop, onMissionSelect: noop, onMainMenu: noop, onNext });
    click(container, '[data-action="next"]');
    expect(onNext).toHaveBeenCalledTimes(1);
    expect(container.textContent).toContain('2:05');
  });
});

describe('loading screen', () => {
  it('clamps progress to [0,1] and swaps to a Start button when ready', () => {
    const container = makeContainer();
    const handle = createLoadingScreen(container, { title: 'Sea Duel', tips: [[['W', 'S'], 'Nose down / up']] });
    handle.setProgress(1.5, 'x');
    expect(container.querySelector('[role="progressbar"]')!.getAttribute('aria-valuenow')).toBe('100');
    const onStart = vi.fn();
    handle.setReady('Start  (Space)', onStart);
    click(container, '[data-action="start"]');
    expect(onStart).toHaveBeenCalledTimes(1);
  });
});

describe('locked content', () => {
  it('opens one air-to-air and one ground strike mission at Bhisiana, and the Simikot airdrop; the rest are listed, locked', () => {
    expect(PLAYABLE_MISSIONS).toEqual(['border-duel', 'border-strike', 'himalaya-airdrop']);
    expect(playableMissions().map(missionKind)).toEqual(['Air-to-air', 'Ground strike', 'Airdrop']);
    expect(playableMissions().map((m) => m.baseId)).toEqual(['bathinda', 'bathinda', 'simikot']);

    const onSelect = vi.fn();
    const list = makeContainer();
    createMissionList(list, { missions: MISSIONS, bases: BASES, progress: {} }, { onSelect, onBack: noop });
    for (const m of MISSIONS) {
      const tile = list.querySelector<HTMLElement>(`[data-mission="${m.id}"]`)!;
      expect(tile.classList.contains('tj-locked')).toBe(missionLocked(m.id));
      tile.click();
    }
    expect(onSelect.mock.calls.map((c) => c[0])).toEqual(['border-duel', 'border-strike', 'himalaya-airdrop']);
  });

  it('groups the Himalaya missions as a campaign: Simikot Lifeline open in slot 2, the other five coming soon', () => {
    const onSelect = vi.fn();
    const list = makeContainer();
    createMissionList(list, { missions: MISSIONS, bases: BASES, progress: {} }, { onSelect, onBack: noop });
    const camp = list.querySelector<HTMLElement>('[data-campaign="himalaya"]')!;
    expect(camp.textContent).toContain('Operation Him Setu');
    // In the campaign, not with the border missions.
    expect(list.querySelector('.tj-ops [data-mission="himalaya-airdrop"]')).toBeNull();
    const cards = Array.from(camp.querySelectorAll<HTMLElement>('.tj-camp-slots > *'));
    expect(cards).toHaveLength(6);
    expect(cards[1]!.dataset.mission).toBe('himalaya-airdrop');
    expect(cards[1]!.classList.contains('tj-locked')).toBe(false);
    const soon = cards.filter((c) => c.classList.contains('tj-camp-slot--soon'));
    expect(soon.map((c) => c.dataset.slot)).toEqual(['1', '3', '4', '5', '6']);
    for (const c of soon) {
      expect(c.dataset.mission).toBeUndefined();
      expect(c.textContent).toContain('Coming soon');
      c.click();
    }
    expect(onSelect).not.toHaveBeenCalled();
    cards[1]!.click();
    expect(onSelect).toHaveBeenCalledWith('himalaya-airdrop');
    // Free Flight's Himalaya entries are not missions here.
    expect(list.querySelector('[data-mission="himalaya-free"]')).toBeNull();
  });

  it('shows INS Hansa locked in Free Flight: it cannot be picked, and a saved Hansa setup falls back to Bhisiana', () => {
    const ff = makeContainer();
    const onFly = vi.fn();
    createFreeFlightSetup(ff, { bases: BASES, def: tejasDefinition, setup: { ...DEFAULT_FREE_FLIGHT, baseId: 'hansa' } }, { onFly, onBack: noop });
    const hansa = ff.querySelector<HTMLElement>('[data-base="hansa"]')!;
    expect(hansa.classList.contains('tj-locked')).toBe(true);
    hansa.click();
    click(ff, '[data-action="fly"]');
    expect(onFly.mock.calls[0]![0].baseId).toBe('bathinda');
  });

  it('still tags an untested base in a briefing', () => {
    const hansaMission = MISSIONS.find((m) => m.baseId === 'hansa')!;
    const b = makeContainer();
    createBriefing(b, { entry: hansaMission, base: BASES.find((x) => x.id === 'hansa'), index: 0, def: tejasDefinition, difficulty: 'veteran', loadout: {}, keys: { target: 'T', launch: 'Enter', weapon: 'Tab', gun: 'Space' } }, { onStart: noop, onBack: noop });
    expect(b.querySelector('[data-role="untested"]')).not.toBeNull();
  });
});

describe('Bhisiana is the main base', () => {
  it('comes first, is the Free Flight default and hosts the recommended first mission', () => {
    expect(BASES[0]!.id).toBe('bathinda');
    expect(DEFAULT_FREE_FLIGHT.baseId).toBe('bathinda');
    expect(MISSIONS[0]!.recommended).toBe(true);
    expect(MISSIONS[0]!.baseId).toBe('bathinda');
    expect(MISSIONS.filter((m) => m.recommended)).toHaveLength(1);
    // INS Hansa's missions come after all of Bhisiana's.
    const firstHansa = MISSIONS.findIndex((m) => m.baseId === 'hansa');
    expect(MISSIONS.slice(firstHansa).every((m) => m.baseId === 'hansa')).toBe(true);
  });
});

describe('feedback form', () => {
  it('links to the Typeform with the build and screen, opening in a new tab', async () => {
    const { feedbackUrl, FEEDBACK_URL, GAME_VERSION } = await import('../../src/ui/links');
    expect(FEEDBACK_URL).toBe('https://chiragveerwani.typeform.com/to/I9Z0VYl3');
    const url = new URL(feedbackUrl({ screen: 'debrief', missionId: 'border-duel', quality: 'high' })!);
    expect(url.origin + url.pathname).toBe(FEEDBACK_URL);
    expect(url.searchParams.get('version')).toBe(GAME_VERSION);
    expect(url.searchParams.get('screen')).toBe('debrief');
    expect(url.searchParams.get('mission')).toBe('border-duel');

    const container = makeContainer();
    createMainMenu(container, { ...menuOptions, feedbackUrl: feedbackUrl({ screen: 'menu' })! }, menuCallbacks);
    const a = container.querySelector('a[href^="https://chiragveerwani.typeform.com/"]') as HTMLAnchorElement;
    expect(a).not.toBeNull();
    expect(a.target).toBe('_blank');
    expect(a.rel).toContain('noopener');
  });
});
