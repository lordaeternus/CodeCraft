import fs from 'node:fs';
import { expect, it, vi } from 'vitest';
import { fetchShell, fetchThreadDetail, type Fetcher } from './api';

const origin = 'http://127.0.0.1:3773';
const token = 'fake-token';
const headers = { Authorization: 'Bearer fake-token', 'x-t3-orchestration-protocol': '2' };
const fixture = (name: string) => fs.readFileSync(new URL(`../../../docs/fixtures/${name}.sample.json`, import.meta.url), 'utf8');
const stub = (status: number, body = '') => vi.fn<Fetcher>().mockResolvedValue({ status, text: async () => body });

it.each([[401, 'unauthorized'], [404, 'not_found'], [400, 'incompatible'], [426, 'incompatible'], [500, 'other']])('maps HTTP %i to %s', async (status, failure) => {
  expect(await fetchShell(origin, token, stub(status))).toMatchObject({ ok: false, failure });
});

it.each(['TypeError', 'TimeoutError'])('maps %s to offline', async (name) => {
  const fetcher = vi.fn<Fetcher>().mockRejectedValue(new DOMException('fake failure', name));
  expect(await fetchShell(origin, token, fetcher)).toMatchObject({ ok: false, failure: 'offline' });
});

it.each(['{', 'null', '{"schemaVersion":1,"threads":[],"projects":[]}', '{"schemaVersion":2,"threads":{}}'])('rejects invalid shell: %s', async (body) => {
  expect(await fetchShell(origin, token, stub(200, body))).toMatchObject({ ok: false, failure: 'incompatible' });
});

it('accepts the shell fixture and sends the expected URL and headers', async () => {
  const text = fixture('shell');
  const fetcher = stub(200, text);
  expect(await fetchShell(origin, token, fetcher)).toEqual({ ok: true, data: JSON.parse(text) });
  expect(fetcher).toHaveBeenCalledExactlyOnceWith(`${origin}/api/orchestration/shell?omitIdleSubagents=1&omitOlderSettled=1`, { headers, signal: expect.any(AbortSignal) });
});

it('accepts the detail fixture, encodes the id, and keeps the root history flag', async () => {
  const text = fixture('thread-detail');
  const fetcher = stub(200, text);
  const body = JSON.parse(text);
  expect(await fetchThreadDetail(origin, token, 'thread:subagent:abc%3A1', fetcher)).toEqual({ ok: true, data: { ...body.projection, hasMoreHistory: true } });
  expect(fetcher).toHaveBeenCalledExactlyOnceWith(`${origin}/api/orchestration/threads/thread%3Asubagent%3Aabc%253A1/bounded`, { headers, signal: expect.any(AbortSignal) });
});

it('rejects a malformed projection and defaults a non-boolean history flag to false', async () => {
  const projection = { turnItems: [], subagents: [], providerTurns: [], messages: [] };
  expect(await fetchThreadDetail(origin, token, 'id', stub(200, '{"projection":null}'))).toMatchObject({ ok: false, failure: 'incompatible' });
  expect(await fetchThreadDetail(origin, token, 'id', stub(200, JSON.stringify({ projection, hasMoreHistory: 'true' }))))
    .toEqual({ ok: true, data: { ...projection, hasMoreHistory: false } });
});
