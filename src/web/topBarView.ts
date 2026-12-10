import { nextTheme, type Theme } from './preferences';

/** Visões principais da barra: Mapa, Quadro e Arena (duelos A/B de modelos). */
export type ViewMode = 'map' | 'board' | 'arena';

/** Ordem do alternador `Mapa | Quadro | Arena`; é a mesma do atalho V. */
export const VIEW_MODES: readonly { mode: ViewMode; label: string }[] = [
  { mode: 'map', label: 'Mapa' },
  { mode: 'board', label: 'Quadro' },
  { mode: 'arena', label: 'Arena' },
];

/** Próxima visão do atalho V (e da paleta): Mapa → Quadro → Arena → Mapa. */
export function nextViewMode(current: ViewMode): ViewMode {
  const index = VIEW_MODES.findIndex(({ mode }) => mode === current);
  return VIEW_MODES[(index + 1) % VIEW_MODES.length].mode;
}

/** Textos e estado do alternador de tema no menu ⋯: mostra o tema atual e diz para qual ele vai. */
export function themeToggleView(theme: Theme): { icon: string; current: string; next: string; title: string } {
  const names: Record<Theme, { icon: string; label: string }> = {
    dark: { icon: '🌙', label: 'Escuro' },
    parchment: { icon: '📜', label: 'Pergaminho' },
  };
  const target = nextTheme(theme);
  return { icon: names[theme].icon, current: names[theme].label, next: names[target].label, title: `Mudar para o tema ${names[target].label}` };
}

/** O menu ⋯ nunca esconde alerta crítico: com alerta de Sentinelas, o botão ganha um ponto e uma descrição. */
export function moreMenuAlert(sentinelCount: number): { dot: boolean; description: string | undefined } {
  const count = Math.max(0, Math.trunc(sentinelCount) || 0);
  return count > 0
    ? { dot: true, description: `${count} ${count === 1 ? 'alerta ou patrulha atrasada' : 'alertas ou patrulhas atrasadas'} em Sentinelas` }
    : { dot: false, description: undefined };
}

/** Rótulo da pílula de missões em campo (centro da barra): texto completo e a forma curta, só com o número, para telas estreitas. */
export function inFieldLabel(running: number): { full: string; short: string } {
  return { full: `${running} em campo`, short: String(running) };
}

/** Rótulo da pílula de decisões; o número aparece sempre, para a largura da barra não pular. */
export function decisionsLabel(count: number): { full: string; short: string } {
  const total = Math.max(0, count);
  return { full: `Decisões (${total})`, short: String(total) };
}

/** Estado do botão de avisos do sistema: texto, ícone e descrição conforme esteja ligado. */
export function notifyToggleView(active: boolean): { icon: string; label: string; title: string } {
  return active
    ? { icon: '🔔', label: 'Avisos do SO', title: 'Desligar avisos do sistema' }
    : { icon: '🔕', label: 'Avisos do SO', title: 'Avisar quando uma missão precisar de mim' };
}

/** Estado do botão de som. */
export function soundToggleView(muted: boolean): { icon: string; label: string; title: string } {
  return muted
    ? { icon: '🔇', label: 'Som', title: 'Ativar som' }
    : { icon: '🔊', label: 'Som', title: 'Silenciar' };
}
