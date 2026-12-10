import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { isInside, listFolders, samePath } from './folders';
import type { T3Project } from './t3/api';

let tmp: string;
beforeEach(() => { tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'guarnicao-folders-')); });
afterEach(() => { fs.rmSync(tmp, { recursive: true, force: true }); });

function project(id: string, title: string, workspaceRoot: string): T3Project {
  return { id, title, workspaceRoot, archivedAt: null };
}

test('resolves paths when comparing without regard to case', () => {
  expect(samePath(tmp, path.join(tmp.toUpperCase(), 'child', '..'))).toBe(true);
  expect(samePath(tmp, path.join(tmp, 'child'))).toBe(false);
});

test('checks strict descendants rather than path prefixes', () => {
  expect(isInside('C:\\A', 'C:\\A\\b')).toBe(true);
  expect(isInside('C:\\A', 'C:\\AB')).toBe(false);
  expect(isInside('C:\\A', 'c:\\a\\b\\c')).toBe(true);
  expect(isInside('C:\\A', 'C:\\A')).toBe(false);
  expect(isInside('C:\\A', 'D:\\A\\b')).toBe(false);
});

test('lists only eligible direct folders in order, with project IDs and visibility', () => {
  const root = path.join(tmp, 'root');
  for (const name of ['Zulu', 'Beta', 'Alpha', '.ignored', 'node_modules', 'Alpha/nested']) {
    fs.mkdirSync(path.join(root, name), { recursive: true });
  }
  fs.writeFileSync(path.join(root, 'file.txt'), '');
  const projects = [
    project('alpha', 'Alpha title', path.join(root, 'ALPHA')),
    project('beta', 'Beta title', path.join(root, 'Beta')),
    project('nested', 'Nested project', path.join(root, 'Alpha', 'nested')),
    { ...project('archived', 'Archived project', path.join(tmp, 'archived')), archivedAt: '2026-12-04' },
  ];
  expect(listFolders(root, projects, ['beta', 'nested'])).toEqual({
    rootFolder: root,
    folders: [
      { name: 'Alpha', path: path.join(root, 'Alpha'), projectId: 'alpha', visible: true },
      { name: 'Beta', path: path.join(root, 'Beta'), projectId: 'beta', visible: false },
      { name: 'Zulu', path: path.join(root, 'Zulu'), projectId: null, visible: false },
    ],
    otherProjects: [{ name: 'Nested project', path: path.join(root, 'Alpha', 'nested'), projectId: 'nested', visible: false }],
  });
});

test('ignores archived projects when matching folders', () => {
  const root = path.join(tmp, 'root');
  fs.mkdirSync(path.join(root, 'Old'), { recursive: true });
  const archived = { ...project('old', 'Old', path.join(root, 'Old')), archivedAt: '2026-12-04' };
  expect(listFolders(root, [archived], []).folders).toEqual([
    { name: 'Old', path: path.join(root, 'Old'), projectId: null, visible: false },
  ]);
});

test('treats a root without read permission as empty', () => {
  const denied = Object.assign(new Error('denied'), { code: 'EPERM' });
  const spy = vi.spyOn(fs, 'readdirSync').mockImplementation(() => { throw denied; });
  try {
    expect(listFolders(tmp, [], [])).toEqual({ rootFolder: tmp, folders: [], otherProjects: [] });
  } finally {
    spy.mockRestore();
  }
});

test('lists projects separately when the root is empty or missing', () => {
  const workspace = path.join(tmp, 'workspace');
  const projects = [project('p', 'Project', workspace)];
  for (const root of ['', path.join(tmp, 'missing')]) {
    expect(listFolders(root, projects, [])).toEqual({
      rootFolder: root,
      folders: [],
      otherProjects: [{ name: 'Project', path: workspace, projectId: 'p', visible: true }],
    });
  }
});
