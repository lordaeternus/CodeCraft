import { expect, it } from 'vitest';
import { checkRequest, createCsrfToken, safeCliText, safeGitRef } from './security';

it.each([
  ['feat/entrega-5', true, true], ['Entrega de cobrança', false, true],
  ['feat/../entrega', false, true], ['-opção', false, false], ['linha\nnova', false, false],
  ['ramo\u0000', false, false], ['ramo\u007f', false, false],
] as const)('valida argumentos e refs: %j', (value, git, cli) => {
  expect(safeGitRef(value)).toBe(git);
  expect(safeCliText(value)).toBe(cli);
});

const host = '127.0.0.1:4317';
const origin = `http://${host}`;
const token = createCsrfToken();

it('creates distinct 32-byte hex tokens', () => {
  expect(token).toMatch(/^[0-9a-f]{64}$/);
  expect(createCsrfToken()).not.toBe(token);
});

it.each([
  ['host errado', 'GET', 'example.test:4317', undefined, undefined, false],
  ['POST sem origem', 'POST', host, undefined, token, false],
  ['POST com token errado', 'POST', host, origin, 'z'.repeat(64), false],
  ['POST com token de tamanho errado', 'POST', host, origin, 'z', false],
  ['POST correto', 'POST', host, origin, token, true],
  ['GET com origem de outro site', 'GET', host, 'https://example.test', undefined, false],
  ['GET sem origem', 'GET', host, undefined, undefined, true],
] as const)('%s', (_label, method, host, origin, received, ok) => {
  const result = checkRequest({ method, host, origin, token: received }, token);
  expect(result).toMatchObject(ok ? { ok } : { ok, status: 403 });
});
