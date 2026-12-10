import { cameraBus } from '../game/cameraBus';
import { store, type AppState } from '../store';
import { closeBeside, openBeside, pinBeside, swapSlots } from '../splitView';
import { nextViewMode } from '../topBarView';

export function toggleView() {
  store.set({ viewMode: nextViewMode(store.get().viewMode) });
}

export function showHeroOnMap(id: string, openChat = false) {
  store.set({ viewMode: 'map', selection: openChat ? { kind: 'hero', id } : null });
  cameraBus.focusHero(id);
}

export function showProjectOnMap(id: string) {
  store.set({ viewMode: 'map', selection: { kind: 'project', id } });
  cameraBus.focusProject(id);
}

/** Abre uma conversa no painel do lado (Shift+Clique ou ⊞). Em telas estreitas abre normalmente. */
export function openHeroBeside(id: string, extra: Partial<AppState> = {}) {
  const { selection, splitThreadId } = store.get();
  store.set({ ...extra, ...openBeside({ selection, splitThreadId }, id, window.innerWidth) });
  cameraBus.focusHero(id);
}

export function pinSelectionBeside() {
  const { selection, splitThreadId } = store.get();
  store.set(pinBeside({ selection, splitThreadId }, window.innerWidth));
}

export function swapChatSlots() {
  const { selection, splitThreadId } = store.get();
  store.set(swapSlots({ selection, splitThreadId }));
}

export function closeSideChat() {
  const { selection, splitThreadId } = store.get();
  store.set(closeBeside({ selection, splitThreadId }));
}
