import { describe, expect, it } from 'vitest';
import type { ChatItem } from '../shared/types';
import { cacheChip, cacheCountdown, contextLine, olderHistory, tokenLabel } from './contextView';

const item = (id: string, kind: ChatItem['kind'], text: string): ChatItem => ({ id, kind, text, running: false });
const you = (text: string) => item(`v-${text}`, 'voce', text);
const ai = (text: string) => item(`a-${text}`, 'ia', text);
const texts = (items: ChatItem[]) => items.map(({ kind, text }) => `${kind}:${text}`);

describe('tokenLabel', () => {
  it('abrevia em mil e milhão com vírgula decimal', () => {
    expect(tokenLabel(950)).toBe('950');
    expect(tokenLabel(12_400)).toBe('12,4k');
    expect(tokenLabel(246_800)).toBe('246,8k');
    expect(tokenLabel(1_000_000)).toBe('1M');
  });
});

describe('contextLine', () => {
  it('mostra o uso e o percentual com o limite conhecido', () => {
    expect(contextLine({ used: 246_800, max: 1_000_000 })).toEqual({ label: 'Contexto: 246,8k / 1M (25%)', percent: 25 });
    expect(contextLine({ used: 2_000_000, max: 1_000_000 }).percent).toBe(100);
  });
  it('mostra só os tokens do turno quando o limite é desconhecido', () => {
    expect(contextLine({ used: 12_400, max: 0 })).toEqual({ label: 'Tokens no turno: 12,4k', percent: null });
  });
});

describe('cacheChip', () => {
  it('usa o acerto calculado pelo servidor e detalha entrada, cache, saída e raciocínio', () => {
    expect(cacheChip({ used: 1, max: 0, inputTokens: 223_955, cachedInputTokens: 219_480, outputTokens: 993,
      reasoningOutputTokens: 0, cacheHitPercent: 98 })).toEqual({
      label: 'Cache: 98%', title: 'Entrada: 224k · Cache: 219,5k · Saída: 993 · Raciocínio: 0',
    });
  });
  it('calcula o percentual quando o servidor não enviou e troca o que falta por traço', () => {
    expect(cacheChip({ used: 1, max: 0, inputTokens: 200, cachedInputTokens: 50 })).toEqual({
      label: 'Cache: 25%', title: 'Entrada: 200 · Cache: 50 · Saída: — · Raciocínio: —',
    });
  });
  it('some sem entrada ou sem cache lido', () => {
    expect(cacheChip({ used: 1, max: 0 })).toBeNull();
    expect(cacheChip({ used: 1, max: 0, inputTokens: 100, cachedInputTokens: 0 })).toBeNull();
    expect(cacheChip({ used: 1, max: 0, inputTokens: 0, cachedInputTokens: 10 })).toBeNull();
    expect(cacheChip({ used: 1, max: 0, cachedInputTokens: 10 })).toBeNull();
  });
});

describe('cacheCountdown', () => {
  const now = Date.parse('2026-12-04T21:00:00Z');
  const at = (minutes: number) => new Date(now + minutes * 60_000).toISOString();
  it('arredonda os minutos restantes para cima', () => {
    expect(cacheCountdown(at(42), now)).toEqual({ minutes: 42, tone: 'warm' });
    expect(cacheCountdown(new Date(now + 41 * 60_000 + 1).toISOString(), now)).toEqual({ minutes: 42, tone: 'warm' });
    expect(cacheCountdown(new Date(now + 1_000).toISOString(), now)).toEqual({ minutes: 1, tone: 'ending' });
  });
  it('fica âmbar nos últimos 10 minutos, inclusive', () => {
    expect(cacheCountdown(at(11), now)?.tone).toBe('warm');
    expect(cacheCountdown(at(10), now)).toEqual({ minutes: 10, tone: 'ending' });
    expect(cacheCountdown(at(3), now)?.tone).toBe('ending');
  });
  it('some quando expira ou a data não existe ou é inválida', () => {
    expect(cacheCountdown(at(0), now)).toBeNull();
    expect(cacheCountdown(at(-5), now)).toBeNull();
    expect(cacheCountdown(undefined, now)).toBeNull();
    expect(cacheCountdown('amanhã', now)).toBeNull();
  });
});

describe('olderHistory', () => {
  it('soma só o que vem antes da conversa atual, preservando a ordem', () => {
    const history = [you('a'), ai('b'), you('c'), ai('d'), you('e')];
    const current = [you('c'), item('t', 'ferramenta', 'Leu um arquivo'), ai('d'), you('e')];
    expect(texts(olderHistory(current, history))).toEqual(['voce:a', 'ia:b']);
  });
  it('não perde mensagens antigas iguais às atuais (mesmo texto e papel)', () => {
    const history = [you('ok'), ai('certo'), you('ok'), ai('feito')];
    expect(texts(olderHistory([you('ok'), ai('feito')], history))).toEqual(['voce:ok', 'ia:certo']);
  });
  it('ignora a última mensagem atual, que pode estar em andamento', () => {
    const history = [you('a'), ai('b'), you('c'), ai('resposta completa')];
    const current = [you('c'), ai('resposta compl')];
    expect(texts(olderHistory(current, history))).toEqual(['voce:a', 'ia:b']);
  });
  it('ignora mensagens novas que chegaram depois da conversa atual', () => {
    const history = [you('a'), ai('b'), you('c'), ai('d'), you('novo')];
    expect(texts(olderHistory([you('c'), ai('d')], history))).toEqual(['voce:a', 'ia:b']);
  });
  it('não soma nada quando o histórico começa dentro da conversa atual', () => {
    expect(olderHistory([you('a'), ai('b'), you('c'), ai('d')], [you('c'), ai('d')])).toEqual([]);
  });
  it('devolve todo o histórico quando a conversa atual não tem mensagens', () => {
    const history = [you('a'), ai('b')];
    expect(olderHistory([], history)).toEqual(history);
    expect(olderHistory([item('t', 'ferramenta', 'x')], history)).toEqual(history);
    expect(olderHistory([you('a')], [])).toEqual([]);
  });
  it('sem alinhamento, descarta uma a uma só as mensagens repetidas', () => {
    const history = [you('a'), ai('b'), you('z'), ai('y')];
    expect(texts(olderHistory([you('a'), ai('x'), you('w'), ai('v')], history))).toEqual(['ia:b', 'voce:z', 'ia:y']);
  });
  it('ignora mensagens vazias do histórico', () => {
    expect(texts(olderHistory([you('c')], [you('a'), ai('  '), you('c')]))).toEqual(['voce:a']);
  });
});
