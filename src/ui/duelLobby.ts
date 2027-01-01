/**
 * src/ui/duelLobby.ts — "Dogfight a friend" before the fight: the link to send and the wait for the
 * friend, or what went wrong.
 */
import type { ScreenHandle } from '../contracts/ui';
import { mountScreen } from './screenHandle';
import { button, crumb, h, menuKeys } from './kit';

export interface DuelLobbyOptions {
  /** The share link; absent when there is none to offer (something went wrong). */
  link?: string;
  title: string;
  /** What is happening, or what went wrong. */
  status: string;
  onBack(): void;
  /** Shown as the main button (e.g. "Try again"). */
  action?: { label: string; onClick(): void };
}

export interface DuelLobbyHandle extends ScreenHandle {
  setStatus(text: string): void;
}

export function createDuelLobby(container: HTMLElement, o: DuelLobbyOptions): DuelLobbyHandle {
  const status = h('p', { text: o.status, attrs: { role: 'status', 'data-role': 'status' } });
  let first: HTMLElement | undefined;
  let share: HTMLElement | false = false;
  if (o.link) {
    const link = o.link;
    const box = h('input', { className: 'tj-duel-link', attrs: { type: 'text', readonly: '', value: link, 'aria-label': 'Link for your friend', 'data-role': 'link' } });
    box.addEventListener('focus', () => box.select());
    const copy = button('Copy link', () => {
      const done = (): void => {
        copy.textContent = 'Copied';
        setTimeout(() => (copy.textContent = 'Copy link'), 2000);
      };
      // (No clipboard on an insecure page or without permission: select it, for Ctrl+C.)
      if (navigator.clipboard) navigator.clipboard.writeText(link).then(done, () => box.select());
      else box.select();
    }, 'primary', { 'data-action': 'copy' });
    first = copy;
    const row = h('div', { className: 'tj-row' }, copy);
    if (typeof navigator.share === 'function') row.append(button('Share…', () => void navigator.share({ title: 'Marut', text: 'Dogfight me in Marut:', url: link }).catch(() => undefined), 'default', { 'data-action': 'share' }));
    share = h('div', { className: 'tj-stack' }, h('span', { className: 'tj-label', text: 'Send this link to a friend' }), box, row);
  }
  const action = o.action ? button(o.action.label, () => o.action?.onClick(), 'primary', { 'data-action': 'retry' }) : false;
  if (action) first = action;
  const panel = h(
    'div',
    { className: 'tj-panel tj-panel--narrow' },
    crumb('Dogfight a friend'),
    h('div', { className: 'tj-head' }, h('h1', { className: 'tj-title', text: o.title })),
    share,
    status,
    o.link ? h('p', { className: 'tj-note', text: 'You each fly a Tejas with two missiles and a gun. Play on computers with a keyboard, and keep this tab open.' }) : false,
    h('div', { className: 'tj-foot' }, button('Main menu', () => o.onBack(), 'default', { 'data-action': 'main-menu' }), h('div', { className: 'tj-foot-actions' }, action))
  );
  const root = h('div', { className: 'tj-screen tj-duel-lobby' }, panel);
  const handle = mountScreen(container, root);
  const release = menuKeys(root, () => o.onBack(), first ? { initialFocus: first } : {});
  return {
    ...handle,
    setStatus(text: string): void {
      status.textContent = text;
    },
    destroy(): void {
      release();
      handle.destroy();
    },
  };
}
