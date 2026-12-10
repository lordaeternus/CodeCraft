import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import type { RunT3 } from './cli';
import { createTokenManager, fileTokenStore, issueToken, type StoredToken } from './token';

const now = new Date('2026-12-04T00:00:00Z');
const fresh = { sessionId: 'new', token: 'fake-token', expiresAt: '2027-01-03T00:00:00Z' };
const issuance = { code: 0, stdout: JSON.stringify({ ...fresh, scopes: ['orchestration:read', 'orchestration:operate'] }), stderr: 'Electron warning' };
const previous = { sessionId: 'old', token: 'fake-old-token', expiresAt: '2026-12-14T00:00:00Z' };

function memoryStore(current: StoredToken | null = null) {
  return {
    load: () => current,
    save: vi.fn((value: StoredToken) => { current = value; }),
  };
}

it('issues both required scopes, trusts only stdout, and saves the token', async () => {
  const store = memoryStore();
  const run = vi.fn<RunT3>().mockResolvedValue(issuance);
  expect(await issueToken(run, store)).toEqual(fresh);
  expect(run).toHaveBeenCalledExactlyOnceWith(['auth', 'session', 'issue', '--scope', 'orchestration:read', '--scope', 'orchestration:operate', '--ttl', '30d', '--label', 'Guarnicao', '--json']);
  expect(store.load()).toEqual(fresh);
});

it.each([{ ...issuance, code: 1 }, { ...issuance, stdout: '{' }, { ...issuance, stdout: '{"token":1}' }])('returns null without saving invalid output (case %#)', async (result) => {
  const store = memoryStore(previous);
  const run = vi.fn<RunT3>().mockResolvedValue(result);
  expect(await issueToken(run, store)).toBeNull();
  expect(store.save).not.toHaveBeenCalled();
  expect(run).toHaveBeenCalledTimes(1);
});

it('revokes the old session only after saving, ignoring revoke failure', async () => {
  const store = memoryStore(previous);
  const run = vi.fn<RunT3>().mockResolvedValueOnce(issuance).mockImplementationOnce(async () => {
    expect(store.load()).toEqual(fresh);
    return { code: 1, stdout: '', stderr: 'revoke failed' };
  });
  expect(await issueToken(run, store)).toEqual(fresh);
  expect(run).toHaveBeenNthCalledWith(2, ['auth', 'session', 'revoke', 'old']);
  expect(store.save.mock.invocationCallOrder[0]).toBeLessThan(run.mock.invocationCallOrder[1]);
});

it('does not revoke the same session id', async () => {
  const run = vi.fn<RunT3>().mockResolvedValue(issuance);
  expect(await issueToken(run, memoryStore({ ...previous, sessionId: fresh.sessionId }))).toEqual(fresh);
  expect(run).toHaveBeenCalledTimes(1);
});

it('reuses a token valid for ten more days', async () => {
  const run = vi.fn<RunT3>();
  expect(await createTokenManager(() => run, memoryStore(previous), () => now).getValid()).toEqual(previous);
  expect(run).not.toHaveBeenCalled();
});

it('reissues a token valid for only two more hours', async () => {
  const store = memoryStore({ ...previous, expiresAt: '2026-12-04T02:00:00Z' });
  const run = vi.fn<RunT3>().mockResolvedValue(issuance);
  expect(await createTokenManager(() => run, store, () => now).getValid()).toEqual(fresh);
  expect(store.load()).toEqual(fresh);
});

it('shares one issuance promise across three simultaneous refreshes', async () => {
  const run = vi.fn<RunT3>().mockResolvedValue(issuance);
  const manager = createTokenManager(() => run, memoryStore(), () => now);
  const first = manager.refresh();
  const second = manager.refresh();
  const third = manager.refresh();
  expect(second).toBe(first);
  expect(third).toBe(first);
  expect(await Promise.all([first, second, third])).toEqual([fresh, fresh, fresh]);
  expect(run).toHaveBeenCalledTimes(1);
  expect(await manager.getValid()).toEqual(fresh);
  expect(run).toHaveBeenCalledTimes(1);
});

it('can refresh again after the CLI becomes available', async () => {
  const run = vi.fn<RunT3>().mockResolvedValue(issuance);
  const getRunT3 = vi.fn<() => RunT3 | null>().mockReturnValueOnce(null).mockReturnValue(run);
  const manager = createTokenManager(getRunT3, memoryStore(), () => now);
  expect(await manager.getValid()).toBeNull();
  expect(await manager.getValid()).toEqual(fresh);
  expect(run).toHaveBeenCalledTimes(1);
});

it('o arquivo do token é gravado de forma atômica, com nova tentativa em EBUSY', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codecraft-test-'));
  try {
    const file = path.join(dir, 'pasta', 'token.json');
    const store = fileTokenStore(file);
    const real = fs.renameSync.bind(fs);
    const rename = vi.spyOn(fs, 'renameSync').mockImplementationOnce(() => { throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' }); })
      .mockImplementation(real);
    store.save(fresh);
    expect(rename).toHaveBeenCalledTimes(2);
    expect(store.load()).toEqual(fresh);
    expect(fs.readdirSync(path.dirname(file))).toEqual(['token.json']);
  } finally {
    vi.restoreAllMocks();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

it('dois chamadores com o mesmo token recusado: só o primeiro emite, o segundo recebe o novo sem emitir nem revogar outro', async () => {
  const t1 = { ...previous, sessionId: 'sessao-1', token: 'T1' };
  const store = memoryStore(t1);
  const run = vi.fn<RunT3>().mockResolvedValueOnce(issuance).mockResolvedValue({ code: 0, stdout: '', stderr: '' });
  const manager = createTokenManager(() => run, store, () => now);
  expect(await manager.refresh('T1')).toEqual(fresh);
  expect(await manager.refresh('T1')).toEqual(fresh);
  // Uma emissão e uma revogação da sessão antiga; nada além disso.
  expect(run).toHaveBeenCalledTimes(2);
  expect(run).toHaveBeenNthCalledWith(2, ['auth', 'session', 'revoke', 'sessao-1']);
  expect(store.save).toHaveBeenCalledTimes(1);
});

it('chamadores simultâneos com o token recusado dividem uma única emissão', async () => {
  const store = memoryStore({ ...previous, token: 'T1' });
  const run = vi.fn<RunT3>().mockResolvedValueOnce(issuance).mockResolvedValue({ code: 0, stdout: '', stderr: '' });
  const manager = createTokenManager(() => run, store, () => now);
  expect(await Promise.all([manager.refresh('T1'), manager.refresh('T1')])).toEqual([fresh, fresh]);
  expect(run.mock.calls.filter(([args]) => args[2] === 'issue')).toHaveLength(1);
});

it('sem token recusado, ou com o recusado ainda vigente, o refresh continua emitindo um novo', async () => {
  const run = vi.fn<RunT3>().mockResolvedValue(issuance);
  const store = memoryStore({ ...previous, token: 'T1' });
  expect(await createTokenManager(() => run, store, () => now).refresh()).toEqual(fresh);
  const same = memoryStore({ ...previous, token: 'T1' });
  expect(await createTokenManager(() => run, same, () => now).refresh('T1')).toEqual(fresh);
  expect(run.mock.calls.filter(([args]) => args[2] === 'issue')).toHaveLength(2);
});

it('um token atual já vencido não é devolvido no lugar do recusado', async () => {
  const run = vi.fn<RunT3>().mockResolvedValue(issuance);
  const store = memoryStore({ ...previous, token: 'T2', expiresAt: '2026-12-04T02:00:00Z' });
  expect(await createTokenManager(() => run, store, () => now).refresh('T1')).toEqual(fresh);
  expect(run).toHaveBeenCalled();
});
