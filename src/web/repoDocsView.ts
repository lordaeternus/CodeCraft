import type { ObsidianProjectView, RepoDocEntryView, RepoDocsView, RepoTodoView } from '../shared/types';

const MAX_TITLE = 72;

/** Corta em `max` caracteres sem partir um par substituto (emoji). */
function cut(text: string, max: number): string {
  if (text.length <= max) return text;
  let end = max;
  const last = text.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) end--;
  return text.slice(0, end).trimEnd();
}

/** Texto pré-preenchido de missão, esquadrão ou duelo a partir de uma tarefa `- [ ]` do repositório. */
export function repoTodoDraft(todo: Pick<RepoTodoView, 'file' | 'lineNumber' | 'text'>): { draftTitle: string; draftText: string } {
  const text = todo.text.replace(/\s+/g, ' ').trim();
  return {
    draftTitle: cut(text, MAX_TITLE),
    draftText: `Tarefa do repositório (${todo.file}, linha ${todo.lineNumber}):\n\n${text}\n\nLeia ${todo.file} e a documentação do projeto antes de agir e proponha o plano se houver decisões importantes.`,
  };
}

export function repoTodoKey(todo: Pick<RepoTodoView, 'file' | 'lineNumber'>): string {
  return `${todo.file}:${todo.lineNumber}`;
}

export interface RepoTodoGroup { file: string; title: string; todos: RepoTodoView[] }

/** Tarefas abertas e concluídas, cada grupo por arquivo, na ordem em que os documentos aparecem na lista. */
export function groupRepoTodos(view: Pick<RepoDocsView, 'docs' | 'todos'>): { open: RepoTodoGroup[]; done: RepoTodoGroup[] } {
  const titles = new Map(view.docs.map(doc => [doc.file, doc.title]));
  const order = new Map(view.docs.map((doc, index) => [doc.file, index]));
  const build = (done: boolean): RepoTodoGroup[] => {
    const groups = new Map<string, RepoTodoGroup>();
    for (const todo of view.todos) {
      if (todo.done !== done) continue;
      const group = groups.get(todo.file) ?? { file: todo.file, title: titles.get(todo.file) ?? todo.file, todos: [] };
      group.todos.push(todo);
      groups.set(todo.file, group);
    }
    return [...groups.values()].sort((a, b) => (order.get(a.file) ?? Infinity) - (order.get(b.file) ?? Infinity));
  };
  return { open: build(false), done: build(true) };
}

export const countTodos = (groups: RepoTodoGroup[]): number => groups.reduce((sum, group) => sum + group.todos.length, 0);

/** `1,2 KB`, `256 KB`… (sempre em pt-BR). */
export function formatDocSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  return `${kb < 10 ? kb.toFixed(1).replace('.', ',') : Math.round(kb)} KB`;
}

export function docSummaryLine(doc: Pick<RepoDocEntryView, 'file' | 'sizeBytes' | 'todosOpen' | 'todosDone'>): string {
  const total = doc.todosOpen + doc.todosDone;
  const tasks = total ? ` · ${doc.todosOpen} ${doc.todosOpen === 1 ? 'aberta' : 'abertas'} de ${total}` : '';
  return `${doc.file} · ${formatDocSize(doc.sizeBytes)}${tasks}`;
}

/** A sub-aba Obsidian só existe quando o cofre está configurado e há uma nota de memória deste projeto. */
/** Depois de reler a lista: o documento aberto continua aberto só se ainda existir. */
export function keepSelectedDoc(selected: string | null, docs: Pick<RepoDocEntryView, 'file'>[]): string | null {
  return selected && docs.some(doc => doc.file === selected) ? selected : null;
}

export function showObsidianTab(status: Pick<ObsidianProjectView, 'configured' | 'found'> | null | undefined): boolean {
  return status?.configured === true && status.found === true;
}
