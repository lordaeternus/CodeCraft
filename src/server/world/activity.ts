import type { Activity } from '../../shared/types';
import type { T3TurnItem } from '../t3/api';
import { normalize } from './roles';

export interface ActivityInfo { activity: Activity; label: string; detail: string }

export const ACTIVITY_LABEL: Record<Activity, string> = {
  pensando: 'Pensando', editando: 'Editando', comando: 'Rodando comando', testando: 'Testando',
  lendo: 'Lendo', pesquisando: 'Pesquisando', delegando: 'Delegando', nenhuma: '',
};

const ignoredTypes = new Set([
  'checkpoint', 'todo_list', 'user_message', 'notification', 'system_notice', 'thread_created',
  'handoff', 'fork', 'feedback_request', 'run_interrupt_request', 'run_interrupt_result',
]);

function info(activity: Activity, detail = ''): ActivityInfo {
  return { activity, label: ACTIVITY_LABEL[activity], detail };
}

function basename(path: unknown): string {
  return typeof path === 'string' ? path.split(/[/\\]/).at(-1) ?? '' : '';
}

export function classifyCommand(command: string): 'testando' | 'comando' {
  return /\b(test|tests|vitest|jest|pytest|playwright|tsc|typecheck|lint|eslint|build)\b/i.test(command) ? 'testando' : 'comando';
}

function extractFile(input: Record<string, unknown>): string {
  return basename(input.file_path ?? input.Path ?? input.path ?? input.target_file ?? input.filename ?? input.fileName);
}

function extractCommand(input: unknown): string {
  if (typeof input === 'string') return input;
  if (!input || typeof input !== 'object') return '';
  const fields = input as Record<string, unknown>;
  const command = fields.command ?? fields.CommandLine ?? fields.cmd ?? '';
  return typeof command === 'string' ? command : '';
}

function extractQuery(input: Record<string, unknown>): string {
  const query = input.pattern ?? input.query ?? input.Query ?? input.url ?? input.Url;
  return typeof query === 'string' ? query : '';
}

function commandInfo(input: unknown): ActivityInfo {
  const command = extractCommand(input);
  return info(classifyCommand(command), command.slice(0, 60));
}

export const EDIT_TOOLS: readonly string[] = ['edit', 'edit_file', 'write', 'write_file', 'multiedit', 'multi_replace_file_content', 'replace_file_content', 'apply_patch', 'notebookedit'];

export function classifyItem(item: T3TurnItem): ActivityInfo {
  switch (item.type) {
    case 'file_change': return info('editando', basename(item.fileName));
    case 'command_execution': return commandInfo(item.input);
    case 'file_search': return info('lendo');
    case 'web_search': return info('pesquisando');
    case 'subagent': return info('delegando');
    case 'dynamic_tool': {
      const name = item.toolName?.toLowerCase() ?? '';
      const input = item.input && typeof item.input === 'object' ? item.input as Record<string, unknown> : {};
      if (['update_steps', 'ask_question', 'askuserquestion'].includes(name)) return info('pensando');
      if (['read', 'read_file', 'view_file', 'grep', 'grep_search', 'glob', 'find_by_name', 'ls', 'list_dir', 'notebookread', 'codegraph_explore'].includes(name)
        || name.includes('read_file') || name.includes('list_')) return info('lendo', extractFile(input) || extractQuery(input));
      if (EDIT_TOOLS.includes(name)) return info('editando', extractFile(input));
      if (['bash', 'powershell', 'run_command', 'exec_command', 'shell_command', 'terminal'].includes(name)) return commandInfo(item.input);
      if (['web', 'search', 'fetch', 'preview_snapshot', 'preview_navigate'].some(word => name.includes(word))) return info('pesquisando', extractQuery(input));
      if (['agent', 'task', 'delegate', 'subagent', 'invoke_subagent', 'swarm'].some(word => name.includes(word))) return info('delegando');
      return info('comando', item.toolName);
    }
    default: return info('pensando');
  }
}

export function deriveActivity(turnItems: T3TurnItem[]): ActivityInfo {
  const items = turnItems.filter(item => !ignoredTypes.has(item.type)).sort((a, b) => a.ordinal - b.ordinal);
  const last = [...items].reverse().find(item => ['running', 'pending', 'waiting'].includes(item.status)) ?? items.at(-1);
  return last ? classifyItem(last) : info('pensando');
}

export function activityFromProgress(progress: string | null): ActivityInfo {
  if (!progress) return info('pensando');
  const detail = progress.replace(/^Running /, '').slice(0, 60);
  const activity = classifyCommand(progress);
  const reading = activity === 'comando' && ['ler', 'read', 'busca', 'search'].some(word => normalize(progress).includes(word));
  return info(reading ? 'lendo' : activity, detail);
}
