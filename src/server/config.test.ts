import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { defaultObsidianVault, defaultRootFolder, fileConfigStore } from './config';

const emptyConfig = { rootFolder: '', hidden: [], slots: {}, colors: {} };
let tmp: string;

beforeEach(() => { tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'guarnicao-test-')); });
afterEach(() => { vi.restoreAllMocks(); fs.rmSync(tmp, { recursive: true, force: true }); });

test('loads defaults when the file does not exist', () => {
  expect(fileConfigStore(path.join(tmp, 'config.json')).load()).toEqual(emptyConfig);
});

test.each(['{', 'null', '[]'])('loads defaults for invalid config %s', (raw) => {
  const file = path.join(tmp, 'config.json');
  fs.writeFileSync(file, raw);
  expect(fileConfigStore(file).load()).toEqual(emptyConfig);
});

test('keeps valid fields and entries from a partially invalid config', () => {
  const file = path.join(tmp, 'config.json');
  fs.writeFileSync(file, JSON.stringify({
    rootFolder: 42, obsidianVaultPath: 42, hidden: ['a', null], slots: { b: 2, c: '3', negative: -1, tooHigh: 13, fractional: 1.5 },
    colors: { a: 'Blue', b: 'Purple', c: 'green', d: 3 },
  }));
  expect(fileConfigStore(file).load()).toEqual({ rootFolder: '', hidden: ['a'], slots: { b: 2 }, colors: { a: 'Blue', b: 'Purple' } });
});

test('creates the parent directory and round-trips the config with two-space indentation', () => {
  const file = path.join(tmp, 'nested', 'config.json');
  const config = { rootFolder: tmp, hidden: ['a'], slots: { b: 2 }, colors: { b: 'Black' } as const };
  fileConfigStore(file).save(config);
  expect(fs.readFileSync(file, 'utf8')).toBe(JSON.stringify(config, null, 2));
  expect(fileConfigStore(file).load()).toEqual(config);
});

test('preserves the distinction between an unset, disabled and explicit vault', () => {
  const store = fileConfigStore(path.join(tmp, 'config.json'));
  expect(store.load().obsidianVaultPath).toBeUndefined();
  for (const obsidianVaultPath of [tmp, '']) {
    store.save({ ...emptyConfig, obsidianVaultPath });
    expect(store.load().obsidianVaultPath).toBe(obsidianVaultPath);
  }
});

test('detects the default vault only when the directory exists in the supplied home', () => {
  const vault = path.join(tmp, 'Documents', 'Obsidian Vault');
  expect(defaultObsidianVault(tmp)).toBe('');
  fs.mkdirSync(vault, { recursive: true });
  expect(defaultObsidianVault(tmp)).toBe(vault);
});

test('chooses the most common parent without regard to case', () => {
  const projects = ['Other/a', 'Projects/b', 'PROJECTS/c'].map((workspace, index) => ({
    id: String(index), title: workspace, workspaceRoot: path.join(tmp, workspace), archivedAt: null,
  }));
  expect(defaultRootFolder(projects)).toBe(path.join(tmp, 'Projects'));
  expect(defaultRootFolder([])).toBe('');
});

test('grava com escrita atômica: repete o rename em EPERM e não deixa temporário', () => {
  const file = path.join(tmp, 'config.json');
  const store = fileConfigStore(file);
  store.save(emptyConfig);
  const real = fs.renameSync.bind(fs);
  const rename = vi.spyOn(fs, 'renameSync').mockImplementationOnce(() => { throw Object.assign(new Error('EPERM'), { code: 'EPERM' }); })
    .mockImplementation(real);
  store.save({ ...emptyConfig, rootFolder: tmp });
  expect(rename).toHaveBeenCalledTimes(2);
  expect(store.load().rootFolder).toBe(tmp);
  expect(fs.readdirSync(tmp)).toEqual(['config.json']);
});
