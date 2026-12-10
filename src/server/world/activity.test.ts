import { expect, it } from 'vitest';
import detail from '../../../docs/fixtures/thread-detail.sample.json';
import type { T3TurnItem } from '../t3/api';
import { activityFromProgress, classifyItem, deriveActivity } from './activity';

const item = (type: string, patch: Partial<T3TurnItem> = {}): T3TurnItem => ({ id: 'item', type, ordinal: 0, status: 'completed', ...patch });

it('classifies a running test command', () => {
  expect(deriveActivity([item('command_execution', { status: 'running', input: 'npm run test -- login' })]))
    .toEqual({ activity: 'testando', label: 'Testando', detail: 'npm run test -- login' });
});

it('classifies Read and extracts the Windows basename', () => {
  expect(classifyItem(item('dynamic_tool', { toolName: 'Read', input: { file_path: 'C:\\src\\login.tsx' } })))
    .toEqual({ activity: 'lendo', label: 'Lendo', detail: 'login.tsx' });
});

it('classifies a file change and extracts the basename', () => {
  expect(classifyItem(item('file_change', { fileName: 'src/login.tsx' })))
    .toEqual({ activity: 'editando', label: 'Editando', detail: 'login.tsx' });
});

it('falls back to thinking with an empty list', () => {
  expect(deriveActivity([])).toEqual({ activity: 'pensando', label: 'Pensando', detail: '' });
});

it('finds the running test command in the detail fixture', () => {
  expect(deriveActivity(detail.projection.turnItems)).toEqual({
    activity: 'testando', label: 'Testando', detail: 'npm run test -- login',
  });
});

it('prefers the last relevant open item without changing input order', () => {
  const turns = [item('file_change', { ordinal: 3 }), item('web_search', { ordinal: 1, status: 'running' }),
    item('checkpoint', { ordinal: 4, status: 'running' }), item('file_search', { ordinal: 2, status: 'waiting' })];
  expect(deriveActivity(turns).activity).toBe('lendo');
  expect(turns.map(turn => turn.ordinal)).toEqual([3, 1, 4, 2]);
});

it('handles non-text input fields and classifies native progress', () => {
  expect(classifyItem(item('dynamic_tool', { toolName: 'Grep', input: { file_path: 123, pattern: 'login' } })).detail).toBe('login');
  expect(activityFromProgress('Running Ler arquivos')).toEqual({ activity: 'lendo', label: 'Lendo', detail: 'Ler arquivos' });
  expect(activityFromProgress('Running read test').activity).toBe('testando');
  expect(activityFromProgress(null).activity).toBe('pensando');
});

it.each([
  ['read_file', { Path: 'src/login.tsx' }, 'lendo', 'login.tsx'],
  ['edit_file', { Path: 'src/login.tsx' }, 'editando', 'login.tsx'],
  ['run_command', { CommandLine: 'npm test' }, 'testando', 'npm test'],
  ['apply_patch', { path: 'src/login.tsx' }, 'editando', 'login.tsx'],
  ['exec_command', { cmd: 'git status' }, 'comando', 'git status'],
  ['Edit', { file_path: 'src/login.tsx' }, 'editando', 'login.tsx'],
  ['Bash', { command: 'npm test' }, 'testando', 'npm test'],
  ['Bash', 'git status', 'comando', 'git status'],
  ['search_web', { Query: 'exemplo' }, 'pesquisando', 'exemplo'],
  ['invoke_subagent', {}, 'delegando', ''],
  ['AskUserQuestion', {}, 'pensando', ''],
])('classifies %s with input %j', (toolName, input, activity, detail) => {
  expect(classifyItem(item('dynamic_tool', { toolName, input }))).toMatchObject({ activity, detail });
});
