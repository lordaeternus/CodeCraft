import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { readModelOptions, readT3Runtime } from './runtime';

let home: string;
let userdata: string;
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'guarnicao-runtime-'));
  userdata = path.join(home, 'userdata');
  fs.mkdirSync(userdata);
});
afterEach(() => {
  for (const file of fs.readdirSync(userdata)) fs.unlinkSync(path.join(userdata, file));
  fs.rmdirSync(userdata);
  fs.rmdirSync(home);
});

it('reads loopback runtime and trims the environment id', () => {
  const origin = 'http://127.0.0.1:3773';
  fs.writeFileSync(path.join(userdata, 'server-runtime.json'), JSON.stringify({ origin }));
  fs.writeFileSync(path.join(userdata, 'environment-id'), 'environment-1\r\n');
  expect(readT3Runtime(home)).toEqual({ origin, environmentId: 'environment-1' });
});

it('supports localhost with an absent environment id', () => {
  const origin = 'http://localhost:3773';
  fs.writeFileSync(path.join(userdata, 'server-runtime.json'), JSON.stringify({ origin }));
  expect(readT3Runtime(home)).toEqual({ origin, environmentId: null });
});

it('returns null for an absent runtime', () => {
  expect(readT3Runtime(home)).toBeNull();
});

it.each(['{', '{}', '{"origin":42}', '{"origin":"http://example.test:3773"}'])('rejects invalid runtime: %s', (text) => {
  fs.writeFileSync(path.join(userdata, 'server-runtime.json'), text);
  expect(readT3Runtime(home)).toBeNull();
});

it('keeps only well-formed favorites and builds labels', () => {
  const settings = path.join(userdata, 'settings.json');
  expect(readModelOptions(home)).toEqual([]);
  fs.writeFileSync(settings, '{');
  expect(readModelOptions(home)).toEqual([]);
  fs.writeFileSync(settings, JSON.stringify({ favorites: [
    { provider: 'pi', model: 'test-model' }, {}, null, { provider: 'pi' }, { model: 'another' }, { provider: 1, model: 'test' },
  ] }));
  expect(readModelOptions(home)).toEqual([{ provider: 'pi', model: 'test-model', label: 'test-model (pi)' }]);
});

it.each([
  'http://127.0.0.1:3773/api', 'http://127.0.0.1:3773/?a=1', 'http://127.0.0.1:3773/#x', 'http://usuario:senha@127.0.0.1:3773',
  'https://127.0.0.1:3773', 'http://localhost.exemplo.test:3773', 'http://127.0.0.1.exemplo.test:3773', 'http://127.0.0.1:3773@exemplo.test',
  'http://[::1]:3773', 'ftp://127.0.0.1:3773', '127.0.0.1:3773', 'http://',
])('rejeita origem fora do formato local estrito: %s', (origin) => {
  fs.writeFileSync(path.join(userdata, 'server-runtime.json'), JSON.stringify({ origin }));
  expect(readT3Runtime(home)).toBeNull();
});

it('aceita a barra final e normaliza a origem; environment-id vazio vira null', () => {
  fs.writeFileSync(path.join(userdata, 'server-runtime.json'), JSON.stringify({ origin: 'http://localhost:3773/' }));
  fs.writeFileSync(path.join(userdata, 'environment-id'), ' \r\n');
  expect(readT3Runtime(home)).toEqual({ origin: 'http://localhost:3773', environmentId: null });
});
