import type { ChatItem, ContextTelemetry } from '../shared/types';

const tokenFormat = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 1 });

/** Quantidade de tokens abreviada: 950, 12,4k, 1M. */
export const tokenLabel = (value: number): string => value >= 1e6 ? `${tokenFormat.format(value / 1e6)}M`
  : value >= 1e3 ? `${tokenFormat.format(value / 1e3)}k` : tokenFormat.format(value);

export interface ContextLine {
  /** `Contexto: 246,8k / 1M (25%)` ou, com limite desconhecido, `Tokens no turno: 12,4k`. */
  label: string;
  /** Percentual de uso (0–100); `null` quando o limite é desconhecido. */
  percent: number | null;
}

export function contextLine(mana: ContextTelemetry): ContextLine {
  if (mana.max <= 0) return { label: `Tokens no turno: ${tokenLabel(mana.used)}`, percent: null };
  const percent = Math.min(100, Math.max(0, Math.round(mana.used / mana.max * 100)));
  return { label: `Contexto: ${tokenLabel(mana.used)} / ${tokenLabel(mana.max)} (${percent}%)`, percent };
}

export interface CacheChip {
  label: string;
  title: string;
}

/** Chip `Cache: N%` com o detalhamento no tooltip; só existe quando há entrada e cache lidos. */
export function cacheChip(mana: ContextTelemetry): CacheChip | null {
  const { inputTokens, cachedInputTokens } = mana;
  if (inputTokens === undefined || cachedInputTokens === undefined || inputTokens <= 0 || cachedInputTokens <= 0) return null;
  const percent = mana.cacheHitPercent ?? Math.min(100, Math.max(0, Math.round(cachedInputTokens / inputTokens * 100)));
  const part = (value: number | undefined) => value === undefined ? '—' : tokenLabel(value);
  return {
    label: `Cache: ${percent}%`,
    title: `Entrada: ${part(inputTokens)} · Cache: ${part(cachedInputTokens)} · Saída: ${part(mana.outputTokens)} · Raciocínio: ${part(mana.reasoningOutputTokens)}`,
  };
}

/** A partir de quantos minutos restantes o chip do cache quente vira âmbar. */
export const CACHE_ENDING_MINUTES = 10;

export interface CacheCountdownState {
  minutes: number;
  /** `ending` = faltam {@link CACHE_ENDING_MINUTES} min ou menos. */
  tone: 'warm' | 'ending';
}

/** Minutos restantes do Prompt Cache (arredondados para cima); `null` quando expirou ou a data é inválida. */
export function cacheCountdown(expiresAt: string | undefined, now: number): CacheCountdownState | null {
  const target = Date.parse(expiresAt ?? '');
  if (!Number.isFinite(target) || target <= now) return null;
  const remaining = target - now;
  return { minutes: Math.ceil(remaining / 60_000), tone: remaining <= CACHE_ENDING_MINUTES * 60_000 ? 'ending' : 'warm' };
}

const isMessage = (item: ChatItem) => (item.kind === 'voce' || item.kind === 'ia') && item.text.trim() !== '';
const keyOf = (item: ChatItem) => `${item.kind}\n${item.text.trim()}`;

/**
 * Mensagens do histórico completo que ainda não aparecem no painel, em ordem cronológica.
 * Alinha a conversa atual dentro do histórico por papel + texto (a última mensagem pode estar em
 * andamento e é ignorada na comparação). Sem alinhamento, descarta só as repetidas, uma a uma.
 */
export function olderHistory(current: ChatItem[], history: ChatItem[]): ChatItem[] {
  const past = history.filter(isMessage);
  const now = current.filter(isMessage).map(keyOf);
  if (past.length === 0 || now.length === 0) return past;
  const keys = past.map(keyOf);
  // Quantas mensagens seguidas de `now` (a partir de `from`) coincidem com o histórico a partir de `at`.
  const run = (at: number, from: number) => {
    let count = 0;
    while (at + count < keys.length && from + count < now.length
      && (keys[at + count] === now[from + count] || from + count === now.length - 1)) count++;
    return count;
  };
  let best = { start: -1, length: 0 };
  for (let start = 0; start < keys.length; start++) {
    const length = run(start, 0);
    if (length >= best.length && length > 0 && keys[start] === now[0]) best = { start, length };
  }
  if (best.start >= 0 && (best.length === Math.min(now.length, keys.length - best.start))) return past.slice(0, best.start);
  // O histórico pode começar no meio da conversa atual: então não há nada mais antigo para somar.
  for (let from = 1; from < now.length; from++) {
    if (keys[0] === now[from] && run(0, from) === Math.min(now.length - from, keys.length)) return [];
  }
  const seen = new Map<string, number>();
  for (const key of now) seen.set(key, (seen.get(key) ?? 0) + 1);
  return past.filter((_, index) => {
    const left = seen.get(keys[index]) ?? 0;
    if (left === 0) return true;
    seen.set(keys[index], left - 1);
    return false;
  });
}
