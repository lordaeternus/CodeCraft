import { randomBytes, timingSafeEqual } from 'node:crypto';

// Argumento do CLI: sem caracteres de controle e sem começar com "-".
export const safeCliText = (value: string) => !/[\u0000-\u001f\u007f]/.test(value) && !value.startsWith('-');
// Nome de ramo/base do Git: começa com letra ou número, sem "..".
export const safeGitRef = (value: string) => /^[A-Za-z0-9][A-Za-z0-9._/@-]*$/.test(value) && !value.includes('..');

export const PORT = 4317;
export const ALLOWED_HOSTS: ReadonlySet<string> = new Set([
  `127.0.0.1:${PORT}`, `localhost:${PORT}`, '127.0.0.1:5173', 'localhost:5173',
]);
export const ALLOWED_ORIGINS: ReadonlySet<string> = new Set([...ALLOWED_HOSTS].map(host => `http://${host}`));

export function createCsrfToken(): string {
  return randomBytes(32).toString('hex');
}

export function checkRequest(
  { method, host, origin, token }: { method: string; host: string | undefined; origin: string | undefined; token: string | undefined },
  expectedToken: string,
): { ok: true } | { ok: false; status: 403; reason: string } {
  if (!host || !ALLOWED_HOSTS.has(host)) return { ok: false, status: 403, reason: 'Endereço do CodeCraft não permitido.' };
  if ((method === 'POST' || (method === 'GET' && origin !== undefined)) && !ALLOWED_ORIGINS.has(origin ?? '')) {
    return { ok: false, status: 403, reason: 'Origem da solicitação não permitida.' };
  }
  if (method === 'POST') {
    const actual = Buffer.from(token ?? '');
    const expected = Buffer.from(expectedToken);
    if (token === undefined || actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
      return { ok: false, status: 403, reason: 'A ação não foi autorizada. Recarregue o CodeCraft e tente de novo.' };
    }
  }
  return { ok: true };
}
