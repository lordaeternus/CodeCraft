import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const css = readFileSync(new URL('./styles.css', import.meta.url), 'utf8');

function block(selector: string): Record<string, string> {
  const start = css.indexOf(`${selector} {`);
  if (start < 0) throw new Error(`Bloco não encontrado: ${selector}`);
  const body = css.slice(css.indexOf('{', start) + 1, css.indexOf('\n}', start));
  const tokens: Record<string, string> = {};
  for (const match of body.matchAll(/^\s*(--[\w-]+):\s*(.+?);\s*$/gm)) tokens[match[1]] = match[2];
  return tokens;
}

const parchment = block(":root, :root[data-theme='parchment']");
const dark = block(":root[data-theme='dark']");

function luminance(hex: string): number {
  const channels = [1, 3, 5].map((index) => parseInt(hex.slice(index, index + 2), 16) / 255)
    .map((value) => (value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4));
  return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
}

function contrast(foreground: string, background: string): number {
  const [light, darker] = [luminance(foreground), luminance(background)].sort((a, b) => b - a);
  return (light + 0.05) / (darker + 0.05);
}

/** Pares texto/fundo realmente usados em styles.css (botões, balões do chat, diff, barra de código, toasts, badges, campos, popovers…). */
const pairs: [text: string, background: string][] = [
  ['--ink', '--paper'], ['--ink', '--paper-elevated'], ['--ink', '--paper-2'], ['--ink', '--paper-3'],
  ['--ink-muted', '--paper'], ['--ink-muted', '--paper-elevated'], ['--ink-muted', '--paper-2'],
  ['--ink-soft', '--paper'],
  ['--on-gold', '--gold'], ['--on-gold', '--gold-bright'],
  ['--on-wood', '--wood'], ['--on-wood', '--wood-dark'], ['--on-wood-muted', '--wood-dark'], ['--dock-title', '--wood-dark'],
  ['--switch-text', '--switch-bg'], ['--on-gold', '--gold'],
  ['--on-solid', '--red-dark'], ['--on-solid', '--success-solid'], ['--on-solid', '--running-solid'], ['--on-solid', '--done-solid'],
  ['--ink', '--bubble-user'], ['--ink', '--question-bg'], ['--ink', '--field-bg'], ['--ink', '--neutral-chip'],
  ['--ink', '--gold-soft'], ['--ink', '--green-soft'], ['--ink', '--red-soft'], ['--ink', '--amber-soft'],
  ['--ink-strong', '--gold-soft'], ['--ink-strong', '--paper'], ['--ink-strong', '--paper-elevated'],
  ['--red-text', '--paper'], ['--red-text', '--paper-elevated'], ['--red-text', '--red-soft'],
  ['--error-text', '--paper'], ['--success-text', '--paper'], ['--success-text', '--paper-elevated'],
  ['--tool-text', '--paper'], ['--teal-deep', '--paper'], ['--teal-deep', '--paper-elevated'],
];

describe.each([['parchment', parchment], ['dark', dark]] as const)('contraste WCAG AA no tema %s', (_name, tokens) => {
  it.each(pairs)('%s sobre %s ≥ 4,5:1', (text, background) => {
    const foreground = tokens[text] ?? parchment[text];
    const surface = tokens[background] ?? parchment[background];
    expect(foreground, text).toMatch(/^#[0-9a-f]{6}$/i);
    expect(surface, background).toMatch(/^#[0-9a-f]{6}$/i);
    expect(contrast(foreground, surface)).toBeGreaterThanOrEqual(4.5);
  });
});

describe('tokens dos temas', () => {
  it('o escuro tem os valores exatos definidos no plano', () => {
    expect(dark).toMatchObject({
      '--paper': '#161922', '--paper-elevated': '#1e2330', '--paper-2': '#252b3b', '--paper-3': '#323a4f',
      '--wood': '#1d2230', '--wood-dark': '#11141d', '--wood-light': '#3b4661',
      '--ink': '#eef2f7', '--ink-muted': '#a6b1c7', '--ink-soft': '#7f8ba3',
      '--font-display': '"Segoe UI", system-ui, sans-serif',
      '--gold': '#eab308', '--gold-bright': '#facc15', '--gold-soft': '#2e2611',
      '--green': '#22c55e', '--green-soft': '#122b1e', '--amber': '#f59e0b', '--amber-soft': '#2f230e',
      '--red': '#ef4444', '--red-dark': '#dc2626', '--red-soft': '#311518', '--teal': '#2dd4bf', '--teal-deep': '#14b8a6',
      '--on-gold': '#11141d',
    });
  });

  it('o pergaminho mantém o visual clássico (Georgia e a paleta original)', () => {
    expect(parchment).toMatchObject({ '--paper': '#f7ecd2', '--ink': '#241912', '--gold': '#f5c842', '--wood': '#6b3f24' });
    expect(parchment['--font-display']).toContain('Georgia');
  });

  it('todo papel de cor definido no pergaminho também é redefinido no escuro', () => {
    const neutral = new Set(['--radius-sm', '--radius-md', '--radius-lg', '--bar-height', '--header-offset', '--font-sans', '--font-mono']);
    const missing = Object.keys(parchment).filter((name) => !neutral.has(name) && !(name in dark));
    expect(missing).toEqual([]);
  });

  it('a barra superior tem 54px de altura', () => {
    expect(parchment['--bar-height']).toBe('54px');
  });

  it('em janelas de 1280 a 1439px a barra compacta o atalho e o Console para caber em uma linha', () => {
    // Medido no demo em 1280x720 (Arena, Console rodando e decisões): sem isso, "+ Nova missão" e o menu ⋯ saíam 59px da tela.
    const start = css.indexOf('@media (max-width: 1439px) {');
    expect(start).toBeGreaterThan(-1);
    const rules = css.slice(start, css.indexOf('\n}', start));
    expect(rules).toContain('.top-bar-actions kbd { display: none; }');
    expect(rules).toMatch(/\.top-bar \.console-pill \.label-full \{[^}]*clip-path: inset\(50%\)/);
    expect(rules).toContain('.top-bar .console-pill .label-short { display: inline; }');
  });
});
