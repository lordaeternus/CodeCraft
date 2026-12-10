import { expect, it } from 'vitest';
import type { T3Thread } from './api';
import { parseProviderEnergy } from './energy';

const now = new Date('2026-12-05T12:00:00Z');
const nextReset = '2026-12-05T14:00:00Z';
const claude = { instanceId: 'claudeAgent', displayName: 'Claude', enabled: true, status: 'ready' };
const antigravity = { instanceId: 'antigravity', displayName: 'Antigravity', enabled: true, status: 'ready', usageLimits: null };
const pi = { instanceId: 'pi', displayName: 'Pi', enabled: true, status: 'ready' };
const thread: T3Thread = {
  id: 'teste', projectId: 'projeto-teste', title: 'Conversa de teste', providerInstanceId: 'pi', modelSelection: null,
  lineage: { parentThreadId: null, relationshipToParent: null }, status: 'running', pendingRuntimeRequest: null,
  hasActionableProposedPlan: false, lastErrorClass: null, latestRunStartedAt: null, latestRunCompletedAt: null,
  settledAt: null, createdAt: now.toISOString(), updatedAt: now.toISOString(),
};

it('extrai as janelas e os créditos no formato real de Claude', () => {
  const checkedAt = now.toISOString();
  const reset = '2026-12-09T14:00:00Z';
  const raw = { ...claude, auth: { status: 'authenticated', label: 'Claude Max' }, usageLimits: {
    checkedAt,
    windows: [
      { id: 'five_hour', kind: 'session', label: 'Session', usedPercent: 76.6, resetsAt: nextReset, windowDurationMins: 300 },
      { id: 'seven_day', kind: 'weekly', label: 'Weekly', usedPercent: 35, resetsAt: reset },
      { id: 'seven_day_fable', kind: 'weekly', label: 'Weekly · Fable', usedPercent: 20, resetsAt: reset },
    ],
    resetCredits: { availableCount: 2, nextExpiresAt: reset },
  } };
  const snapshot = parseProviderEnergy({ providers: [pi, raw, antigravity, { ...claude, enabled: false }] }, [
    thread, { ...thread, modelSelection: { instanceId: 'claudeAgent', model: 'claude-teste' } },
    { ...thread, providerInstanceId: 'claudeAgent', status: 'completed' },
  ], now);
  expect(snapshot.providers.map(({ provider }) => provider)).toEqual(['claudeAgent', 'antigravity', 'pi']);
  expect(snapshot.providers[0]).toEqual({
    provider: 'claudeAgent', displayName: 'Claude', status: 'pronto', planLabel: 'Claude Max', checkedAt,
    windows: [
      { id: 'five_hour', kind: 'session', label: 'Sessão', usedPercent: 77, resetsAt: nextReset },
      { id: 'seven_day', kind: 'weekly', label: 'Semanal', usedPercent: 35, resetsAt: reset },
      { id: 'seven_day_fable', kind: 'weekly', label: 'Semanal · Fable', usedPercent: 20, resetsAt: reset },
    ],
    resetCredits: 2, activeThreads: 1, limitResetAt: null, hasMeter: true, highestPercent: 77,
    note: 'Com folga disponível.',
  });
  expect(snapshot.recommendedAlternative).toBeNull();
});

it('mantém Antigravity e Pi prontos sem fabricar medição', () => {
  const snapshot = parseProviderEnergy({ providers: [pi, antigravity] }, [], now);
  expect(snapshot.providers).toMatchObject(['antigravity', 'pi'].map(provider => ({
    provider, status: 'pronto', hasMeter: false, highestPercent: null, windows: [],
    note: 'Ativo (sem medidor de cota no T3 Code).',
  })));
  expect(snapshot.recommendedAlternative).toBeNull();
});

it('avisa com 85% de uso e recomenda a alternativa com menos conversas ativas', () => {
  const snapshot = parseProviderEnergy({ providers: [pi, antigravity, {
    ...claude, usageLimits: { windows: [{ usedPercent: 85 }] },
  }] }, [{ ...thread, providerInstanceId: 'antigravity' }], now);
  expect(snapshot.providers[0]).toMatchObject({ provider: 'claudeAgent', status: 'atencao', highestPercent: 85 });
  expect(snapshot.recommendedAlternative).toEqual({ provider: 'pi', displayName: 'Pi', reason: 'Disponível sem aviso de limite.' });
});

it('sinaliza limite sem medidor pelo maior reset futuro, mesmo em conversa inativa', () => {
  const snapshot = parseProviderEnergy({ providers: [pi] }, [
    { ...thread, usageLimitResetAt: now.toISOString() },
    { ...thread, usageLimitResetAt: '2026-12-05T13:00:00Z' },
    { ...thread, status: 'completed', usageLimitResetAt: nextReset },
    { ...thread, providerInstanceId: 'antigravity', usageLimitResetAt: '2026-12-06T14:00:00Z' },
  ], now);
  expect(snapshot.providers[0]).toMatchObject({
    provider: 'pi', status: 'limite_atingido', limitResetAt: nextReset, activeThreads: 2, hasMeter: false,
  });
  expect(snapshot.recommendedAlternative).toBeNull();
});

it.each([null, { providers: {} }, { providers: [null, [], { enabled: true }] }])(
  'devolve um retrato vazio para uma configuração inválida: %j', raw => {
    expect(parseProviderEnergy(raw, [], now)).toEqual({ providers: [], recommendedAlternative: null });
  },
);
