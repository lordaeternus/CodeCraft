import { expect, it, vi } from 'vitest';
import { createConfigFetcher } from './configCache';
import type { T3Runtime } from './t3/runtime';

function setup() {
  let time = 1000;
  let runtime: T3Runtime | null = { origin: 'http://127.0.0.1:3773', environmentId: 'env' };
  const resolvers: ((value: { ok: true; data: unknown } | { ok: false }) => void)[] = [];
  const fetchRemote = vi.fn(() => new Promise<{ ok: true; data: unknown } | { ok: false }>(resolve => { resolvers.push(resolve); }));
  const fetchConfig = createConfigFetcher({ readRuntime: () => runtime, fetchRemote, now: () => time });
  return {
    fetchConfig, fetchRemote, resolvers, advance: (ms: number) => { time += ms; },
    setRuntime: (next: T3Runtime | null) => { runtime = next; },
  };
}

it('chamadas simultâneas dividem uma única busca', async () => {
  const { fetchConfig, fetchRemote, resolvers } = setup();
  const calls = [fetchConfig(), fetchConfig(), fetchConfig()];
  expect(fetchRemote).toHaveBeenCalledTimes(1);
  resolvers[0]({ ok: true, data: { providers: [] } });
  expect(await Promise.all(calls)).toEqual([{ providers: [] }, { providers: [] }, { providers: [] }]);
});

it('guarda o resultado por 30 s e busca de novo depois', async () => {
  const { fetchConfig, fetchRemote, resolvers, advance } = setup();
  const first = fetchConfig();
  resolvers[0]({ ok: true, data: 'a' });
  expect(await first).toBe('a');
  advance(29_999);
  expect(await fetchConfig()).toBe('a');
  expect(fetchRemote).toHaveBeenCalledTimes(1);
  advance(1);
  const second = fetchConfig();
  resolvers[1]({ ok: true, data: 'b' });
  expect(await second).toBe('b');
});

it('derruba o cache quando o T3 Code fecha e quando a origem muda', async () => {
  const { fetchConfig, fetchRemote, resolvers, setRuntime } = setup();
  const first = fetchConfig();
  resolvers[0]({ ok: true, data: 'a' });
  await first;
  setRuntime(null);
  expect(await fetchConfig()).toBeNull();
  expect(fetchRemote).toHaveBeenCalledTimes(1);
  setRuntime({ origin: 'http://127.0.0.1:3773', environmentId: 'env' });
  const reopened = fetchConfig();
  resolvers[1]({ ok: true, data: 'b' });
  expect(await reopened).toBe('b');
  setRuntime({ origin: 'http://127.0.0.1:4000', environmentId: 'env' });
  const moved = fetchConfig();
  expect(fetchRemote).toHaveBeenCalledTimes(3);
  resolvers[2]({ ok: true, data: 'c' });
  expect(await moved).toBe('c');
});

it('não grava no cache uma resposta que chegou depois de a origem mudar, nem uma falha', async () => {
  const { fetchConfig, fetchRemote, resolvers, setRuntime } = setup();
  const stale = fetchConfig();
  setRuntime({ origin: 'http://127.0.0.1:4000', environmentId: 'env' });
  resolvers[0]({ ok: true, data: 'antiga' });
  expect(await stale).toBe('antiga');
  const current = fetchConfig();
  expect(fetchRemote).toHaveBeenCalledTimes(2);
  resolvers[1]({ ok: false });
  expect(await current).toBeNull();
  const retry = fetchConfig();
  expect(fetchRemote).toHaveBeenCalledTimes(3);
  resolvers[2]({ ok: true, data: 'nova' });
  expect(await retry).toBe('nova');
});
