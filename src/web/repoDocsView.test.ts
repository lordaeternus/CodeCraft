import { describe, expect, it } from 'vitest';
import type { RepoDocEntryView, RepoTodoView } from '../shared/types';
import { countTodos, docSummaryLine, formatDocSize, groupRepoTodos, keepSelectedDoc, repoTodoDraft, repoTodoKey, showObsidianTab } from './repoDocsView';

const doc = (file: string, title = file): RepoDocEntryView => ({ file, title, sizeBytes: 100, todosOpen: 0, todosDone: 0 });
const todo = (file: string, lineNumber: number, text: string, done = false): RepoTodoView => ({ file, lineNumber, text, done });

describe('keepSelectedDoc', () => {
  it('mantém o documento aberto que ainda existe e fecha o que sumiu', () => {
    expect(keepSelectedDoc('README.md', [doc('README.md'), doc('docs/A.md')])).toBe('README.md');
    expect(keepSelectedDoc('docs/B.md', [doc('README.md')])).toBeNull();
    expect(keepSelectedDoc(null, [doc('README.md')])).toBeNull();
  });
});

describe('repoTodoDraft', () => {
  it('monta título curto e texto com arquivo e linha', () => {
    const draft = repoTodoDraft({ file: 'docs/PLANO.md', lineNumber: 12, text: 'Revisar   o\n contrato' });
    expect(draft.draftTitle).toBe('Revisar o contrato');
    expect(draft.draftText).toContain('(docs/PLANO.md, linha 12)');
    expect(draft.draftText).toContain('Revisar o contrato');
    expect(draft.draftText).toContain('Leia docs/PLANO.md');
  });

  it('limita o título a 72 caracteres sem partir um emoji', () => {
    const long = `${'a'.repeat(71)}😀 resto`;
    const { draftTitle } = repoTodoDraft({ file: 'TODO.md', lineNumber: 1, text: long });
    expect(draftTitle).toBe('a'.repeat(71));
    expect(repoTodoDraft({ file: 'TODO.md', lineNumber: 1, text: 'b'.repeat(200) }).draftTitle).toHaveLength(72);
  });
});

describe('groupRepoTodos', () => {
  const view = {
    docs: [doc('README.md', 'Meu app'), doc('TODO.md', 'Tarefas'), doc('docs/guia.md', 'Guia')],
    todos: [todo('docs/guia.md', 2, 'Escrever'), todo('README.md', 3, 'Revisar'), todo('README.md', 4, 'Pronta', true), todo('TODO.md', 2, 'Rodar'),
      todo('removido.md', 1, 'Sem doc')],
  };

  it('separa abertas e concluídas e agrupa por arquivo na ordem dos documentos', () => {
    const { open, done } = groupRepoTodos(view);
    expect(open.map(group => [group.file, group.title, group.todos.map(item => item.text)])).toEqual([
      ['README.md', 'Meu app', ['Revisar']], ['TODO.md', 'Tarefas', ['Rodar']], ['docs/guia.md', 'Guia', ['Escrever']], ['removido.md', 'removido.md', ['Sem doc']],
    ]);
    expect(done.map(group => [group.file, group.todos.map(item => item.text)])).toEqual([['README.md', ['Pronta']]]);
    expect(countTodos(open)).toBe(4);
    expect(countTodos(done)).toBe(1);
  });

  it('lista vazia não gera grupos', () => {
    expect(groupRepoTodos({ docs: [], todos: [] })).toEqual({ open: [], done: [] });
  });
});

describe('textos e chaves', () => {
  it('chaves de tarefa são únicas por arquivo e linha', () => {
    expect(repoTodoKey({ file: 'a.md', lineNumber: 3 })).not.toBe(repoTodoKey({ file: 'a.md', lineNumber: 4 }));
    expect(repoTodoKey({ file: 'a.md', lineNumber: 3 })).not.toBe(repoTodoKey({ file: 'b.md', lineNumber: 3 }));
  });

  it('formata o tamanho em pt-BR', () => {
    expect(formatDocSize(512)).toBe('512 B');
    expect(formatDocSize(1536)).toBe('1,5 KB');
    expect(formatDocSize(256 * 1024)).toBe('256 KB');
    expect(formatDocSize(-1)).toBe('');
  });

  it('resume o documento com contagem de tarefas só quando há tarefas', () => {
    expect(docSummaryLine({ file: 'README.md', sizeBytes: 2048, todosOpen: 1, todosDone: 2 })).toBe('README.md · 2,0 KB · 1 aberta de 3');
    expect(docSummaryLine({ file: 'AGENTS.md', sizeBytes: 80, todosOpen: 0, todosDone: 0 })).toBe('AGENTS.md · 80 B');
    expect(docSummaryLine({ file: 'TODO.md', sizeBytes: 80, todosOpen: 3, todosDone: 0 })).toContain('3 abertas de 3');
  });
});

describe('showObsidianTab', () => {
  it('só mostra a sub-aba com cofre configurado e nota encontrada', () => {
    expect(showObsidianTab({ configured: true, found: true })).toBe(true);
    expect(showObsidianTab({ configured: true, found: false })).toBe(false);
    expect(showObsidianTab({ configured: false, found: false })).toBe(false);
    expect(showObsidianTab(undefined)).toBe(false);
    expect(showObsidianTab(null)).toBe(false);
  });
});
