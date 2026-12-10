import type { ChangedFileView, ObsidianTodoView } from '../shared/types';

export function missionDraft(text: string, noteName: string) {
  return {
    draftTitle: text.slice(0, 72),
    draftText: `Pendência da memória do projeto (${noteName}):\n\n${text}\n\nLeia a memória do projeto antes de agir e proponha o plano se houver decisões importantes.`,
  };
}

export function splitObsidianTodos(todos: ObsidianTodoView[]) {
  const open: ObsidianTodoView[] = [];
  const done: ObsidianTodoView[] = [];
  for (const todo of todos) (todo.done ? done : open).push(todo);
  return { open, done };
}

export function diarySummary(lastReply: string | undefined, changedFiles: ChangedFileView[]): string {
  const reply = lastReply?.slice(0, 500) ?? '';
  if (!changedFiles.length) return reply;
  const paths = changedFiles.slice(0, 5).map(({ path }) => `- ${path}`).join('\n');
  return [reply, `Arquivos alterados:\n${paths}`].filter(Boolean).join('\n\n').slice(0, 3000);
}
