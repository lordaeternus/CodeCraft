import type { FeedEvent } from './store';

export function isNotifyActive(enabled: boolean, permission: NotificationPermission | undefined): boolean {
  return enabled && permission === 'granted';
}

export function tabTitle(needsYou: number): string {
  return needsYou > 0 ? `(${needsYou}) CodeCraft` : 'CodeCraft';
}

/** Avisa só com a aba escondida, com permissão dada, e nunca por "ouro" de ajudante. */
export function shouldNotify(event: Pick<FeedEvent, 'kind'>, isRoot: boolean,
  state: { enabled: boolean; hidden: boolean; permission: string }): boolean {
  if (!state.enabled || !state.hidden || state.permission !== 'granted') return false;
  return event.kind === 'alerta' || event.kind === 'falha' || (event.kind === 'ouro' && isRoot);
}
