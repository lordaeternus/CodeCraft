import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { extractChecklist, invalidDocName, MAX_DOC_BYTES, MAX_DOCS_FILES, readRepoDocFile, readRepoDocs, toggleRepoDocTodo } from './repoDocs';

let tmp: string;
let repo: string;
let outside: string;

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'codecraft-test-'));
  repo = path.join(tmp, 'repo');
  outside = path.join(tmp, 'fora');
  fs.mkdirSync(path.join(repo, 'docs'), { recursive: true });
  fs.mkdirSync(outside);
});
afterEach(() => { fs.rmSync(tmp, { recursive: true, force: true }); });

const write = (file: string, text: string) => fs.writeFileSync(path.join(repo, ...file.split('/')), text);

/** Cria um link simbólico (junction para pastas no Windows); devolve false se o sistema negar. */
function tryLink(target: string, link: string, kind: 'file' | 'dir'): boolean {
  try {
    fs.symlinkSync(target, link, kind === 'dir' ? 'junction' : 'file');
    return true;
  } catch { return false; }
}

const fileLinkAllowed = (() => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codecraft-test-'));
  try {
    fs.writeFileSync(path.join(dir, 'a.md'), 'a');
    return tryLink(path.join(dir, 'a.md'), path.join(dir, 'b.md'), 'file');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
})();

describe('extração de tarefas', () => {
  const sample = [
    '# Plano', '- [ ] Primeira', '  * [x] Aninhada concluída', '- [X] Maiúscula', '- [ ]   ', '- [ ]sem espaço',
    '```md', '- [ ] Dentro do bloco', '```', '~~~', '- [ ] Também ignorada', '~~~', '- [ ] Depois do bloco', '',
  ];

  it.each(['\n', '\r\n'])('lista só as tarefas reais, com linha 1-based e texto aparado (fim de linha %j)', eol => {
    expect(extractChecklist('TODO.md', sample.join(eol))).toEqual([
      { file: 'TODO.md', lineNumber: 2, text: 'Primeira', done: false },
      { file: 'TODO.md', lineNumber: 3, text: 'Aninhada concluída', done: true },
      { file: 'TODO.md', lineNumber: 4, text: 'Maiúscula', done: true },
      { file: 'TODO.md', lineNumber: 13, text: 'Depois do bloco', done: false },
    ]);
  });

  it('aceita BOM na primeira linha e não quebra a numeração', () => {
    expect(extractChecklist('TODO.md', '\uFEFF- [ ] Com BOM\n- [x] Segunda')).toEqual([
      { file: 'TODO.md', lineNumber: 1, text: 'Com BOM', done: false },
      { file: 'TODO.md', lineNumber: 2, text: 'Segunda', done: true },
    ]);
  });

  it('um bloco maior só fecha com cerca igual ou maior do mesmo tipo', () => {
    const text = ['````', '```', '- [ ] Ainda dentro', '````', '- [ ] Fora'].join('\n');
    expect(extractChecklist('a.md', text).map(todo => todo.text)).toEqual(['Fora']);
  });
});

describe('nomes de documento', () => {
  it.each([
    '', '../segredo.md', 'docs/../README.md', '/etc/hosts.md', 'C:\\x.md', 'C:/x.md', 'docs\\a.md', 'README.md\0.md', 'a.txt', 'package.json',
    'docs/sub/a.md', 'src/a.md', 'NOTAS.md', 'docs/.md', 'docs/.oculto.md', 'README.md:fluxo.md', './README.md', 'docs//a.md',
  ])('recusa %j', file => { expect(invalidDocName(file)).not.toBeNull(); });

  it.each(['README.md', 'AGENTS.md', 'CLAUDE.md', 'TODO.md', 'ROADMAP.md', 'CONTRIBUTING.md', 'docs/guia.md', 'docs/PLANO-V5.md'])('aceita %j', file => {
    expect(invalidDocName(file)).toBeNull();
  });
});

describe('descoberta segura', () => {
  it('lista README, AGENTS e docs/*.md em ordem alfabética e ignora o resto', () => {
    write('README.md', '# Meu app\n- [ ] Tarefa A\n- [x] Tarefa B\n');
    write('AGENTS.md', 'Sem título nem tarefas.\n');
    write('NOTAS.md', '- [ ] Fora da lista');
    write('docs/zeta.md', '# Zeta\n');
    write('docs/alfa.md', '## Alfa\n- [ ] Doc tarefa\n');
    write('docs/imagem.png', 'x');
    fs.mkdirSync(path.join(repo, 'docs', 'sub'));
    write('docs/sub/fundo.md', '- [ ] Fundo demais');
    const view = readRepoDocs(repo);
    expect(view.available).toBe(true);
    expect(view.docs.map(doc => doc.file)).toEqual(['README.md', 'AGENTS.md', 'docs/alfa.md', 'docs/zeta.md']);
    expect(view.docs[0]).toMatchObject({ title: 'Meu app', todosOpen: 1, todosDone: 1 });
    expect(view.docs[1].title).toBe('AGENTS');
    expect(view.todos.map(({ file, lineNumber, text, done }) => [file, lineNumber, text, done])).toEqual([
      ['README.md', 2, 'Tarefa A', false], ['README.md', 3, 'Tarefa B', true], ['docs/alfa.md', 2, 'Doc tarefa', false],
    ]);
  });

  it('limita a 25 arquivos em docs/ e ignora arquivos acima de 256 KB', () => {
    for (let n = 0; n < 30; n++) write(`docs/d${String(n).padStart(2, '0')}.md`, `# D${n}\n`);
    write('docs/a-gigante.md', 'x'.repeat(MAX_DOC_BYTES + 1));
    const docs = readRepoDocs(repo).docs.map(doc => doc.file);
    expect(docs).toHaveLength(MAX_DOCS_FILES);
    expect(docs[0]).toBe('docs/d00.md');
    expect(docs).not.toContain('docs/a-gigante.md');
    expect(readRepoDocFile(repo, 'docs/a-gigante.md')).toMatchObject({ ok: false, status: 413 });
  });

  it('pasta inexistente ou vazia não quebra', () => {
    expect(readRepoDocs(path.join(tmp, 'nao-existe'))).toMatchObject({ available: false, docs: [], todos: [] });
    expect(readRepoDocs('')).toMatchObject({ available: false });
    expect(readRepoDocs(repo)).toMatchObject({ available: true, docs: [], reason: expect.stringContaining('Nenhum') });
  });

  it('lê o conteúdo e bloqueia ../, caminho absoluto, extensão errada e arquivo fora da lista', () => {
    write('README.md', '# Olá\n');
    write('LEIAME.txt', 'x');
    fs.writeFileSync(path.join(tmp, 'segredo.md'), 'segredo');
    expect(readRepoDocFile(repo, 'README.md')).toEqual({ ok: true, doc: { file: 'README.md', markdown: '# Olá\n', sizeBytes: 7 } });
    for (const file of ['../segredo.md', 'docs/../../segredo.md', path.join(tmp, 'segredo.md'), 'LEIAME.txt', 'NOTAS.md', null, undefined, 12]) {
      expect(readRepoDocFile(repo, file)).toMatchObject({ ok: false, status: 400 });
    }
    expect(readRepoDocFile(repo, 'TODO.md')).toMatchObject({ ok: false, status: 404 });
    expect(toggleRepoDocTodo(repo, { file: '../segredo.md', line: 1, text: 'x', done: true })).toMatchObject({ ok: false, status: 400 });
    expect(fs.readFileSync(path.join(tmp, 'segredo.md'), 'utf8')).toBe('segredo');
  });

  it.skipIf(!fileLinkAllowed)('ignora na lista e recusa na leitura e no toggle um arquivo que aponta para fora', () => {
    fs.writeFileSync(path.join(outside, 'externo.md'), '# Externo\n- [ ] Fora\n');
    expect(tryLink(path.join(outside, 'externo.md'), path.join(repo, 'README.md'), 'file')).toBe(true);
    write('AGENTS.md', '# Dentro\n- [ ] Dentro\n');
    expect(readRepoDocs(repo).docs.map(doc => doc.file)).toEqual(['AGENTS.md']);
    expect(readRepoDocFile(repo, 'README.md')).toMatchObject({ ok: false, status: 403 });
    expect(toggleRepoDocTodo(repo, { file: 'README.md', line: 2, text: 'Fora', done: true })).toMatchObject({ ok: false, status: 403 });
    expect(fs.readFileSync(path.join(outside, 'externo.md'), 'utf8')).toBe('# Externo\n- [ ] Fora\n');
  });

  it('ignora docs/ inteiro quando a pasta é um link para fora', () => {
    fs.writeFileSync(path.join(outside, 'x.md'), '# X\n- [ ] Fora\n');
    fs.rmSync(path.join(repo, 'docs'), { recursive: true });
    if (!tryLink(outside, path.join(repo, 'docs'), 'dir')) return; // o sistema negou o link: nada a verificar
    write('README.md', '# Dentro\n');
    expect(readRepoDocs(repo).docs.map(doc => doc.file)).toEqual(['README.md']);
    expect(readRepoDocFile(repo, 'docs/x.md')).toMatchObject({ ok: false, status: 403 });
    expect(toggleRepoDocTodo(repo, { file: 'docs/x.md', line: 2, text: 'Fora', done: true })).toMatchObject({ ok: false, status: 403 });
    expect(fs.readFileSync(path.join(outside, 'x.md'), 'utf8')).toBe('# X\n- [ ] Fora\n');
  });
});

describe('toggle seguro', () => {
  const lines = ['# Plano', '- [ ] Revisar o diff  ', '  * [x] Rodar os testes', 'Texto livre', '- [ ] Outra'];

  it.each([['\n', false], ['\r\n', false], ['\r\n', true]])('troca só o marcador e preserva o fim de linha %j (BOM: %s)', (eol, bom) => {
    const original = (bom ? '\uFEFF' : '') + lines.join(eol);
    write('TODO.md', original);
    expect(toggleRepoDocTodo(repo, { file: 'TODO.md', line: 2, text: 'Revisar o diff', done: true })).toMatchObject({
      ok: true, todo: { file: 'TODO.md', lineNumber: 2, text: 'Revisar o diff', done: true },
    });
    const expected = lines.slice();
    expected[1] = '- [x] Revisar o diff  ';
    expect(fs.readFileSync(path.join(repo, 'TODO.md'), 'utf8')).toBe((bom ? '\uFEFF' : '') + expected.join(eol));
    expect(toggleRepoDocTodo(repo, { file: 'TODO.md', line: 3, text: 'Rodar os testes', done: false })).toMatchObject({ ok: true });
    expected[2] = '  * [ ] Rodar os testes';
    expect(fs.readFileSync(path.join(repo, 'TODO.md'), 'utf8')).toBe((bom ? '\uFEFF' : '') + expected.join(eol));
    expect(fs.readdirSync(repo).filter(name => name.endsWith('.tmp'))).toEqual([]);
  });

  it('marca a tarefa da primeira linha de um arquivo com BOM sem perder o BOM', () => {
    write('TODO.md', '\uFEFF- [ ] Primeira\n- [ ] Segunda\n');
    expect(toggleRepoDocTodo(repo, { file: 'TODO.md', line: 1, text: 'Primeira', done: true })).toMatchObject({ ok: true });
    expect(fs.readFileSync(path.join(repo, 'TODO.md'), 'utf8')).toBe('\uFEFF- [x] Primeira\n- [ ] Segunda\n');
  });

  it('recusa com 409 quando o texto mudou, a linha não é tarefa ou saiu do arquivo, sem gravar nada', () => {
    const original = lines.join('\r\n');
    write('TODO.md', original);
    const base = { file: 'TODO.md', line: 2, text: 'Revisar o diff', done: true };
    for (const input of [{ ...base, text: 'Texto antigo' }, { ...base, line: 4, text: 'Texto livre' }, { ...base, line: 1, text: 'Plano' }, { ...base, line: 40 }, { ...base, line: 0 }]) {
      expect(toggleRepoDocTodo(repo, input)).toMatchObject({ ok: false, status: 409, error: expect.stringContaining('mudou') });
    }
    expect(fs.readFileSync(path.join(repo, 'TODO.md'), 'utf8')).toBe(original);
  });

  it('não confunde uma tarefa dentro de bloco cercado com uma tarefa real', () => {
    const original = ['```', '- [ ] Exemplo', '```', '- [ ] Real'].join('\n');
    write('TODO.md', original);
    expect(toggleRepoDocTodo(repo, { file: 'TODO.md', line: 2, text: 'Exemplo', done: true })).toMatchObject({ ok: false, status: 409 });
    expect(fs.readFileSync(path.join(repo, 'TODO.md'), 'utf8')).toBe(original);
    expect(toggleRepoDocTodo(repo, { file: 'TODO.md', line: 4, text: 'Real', done: true })).toMatchObject({ ok: true });
    expect(fs.readFileSync(path.join(repo, 'TODO.md'), 'utf8')).toBe(['```', '- [ ] Exemplo', '```', '- [x] Real'].join('\n'));
  });

  it('crases triplas em linha não abrem bloco cercado e não escondem as tarefas seguintes', () => {
    write('TODO.md', ['```foo```', '- [ ] Depois do código em linha', '```js', '- [ ] Exemplo', '```', '- [ ] Real'].join('\n'));
    expect(readRepoDocs(repo).todos.map(item => item.text)).toEqual(['Depois do código em linha', 'Real']);
    expect(toggleRepoDocTodo(repo, { file: 'TODO.md', line: 2, text: 'Depois do código em linha', done: true })).toMatchObject({ ok: true });
  });

  it('é idempotente quando a tarefa já está no estado pedido', () => {
    write('TODO.md', '- [x] Pronta\n');
    expect(toggleRepoDocTodo(repo, { file: 'TODO.md', line: 1, text: 'Pronta', done: true })).toMatchObject({ ok: true, todo: { done: true } });
    expect(fs.readFileSync(path.join(repo, 'TODO.md'), 'utf8')).toBe('- [x] Pronta\n');
  });

  it('recusa documento inexistente e pasta de projeto inexistente', () => {
    expect(toggleRepoDocTodo(repo, { file: 'TODO.md', line: 1, text: 'x', done: true })).toMatchObject({ ok: false, status: 404 });
    expect(toggleRepoDocTodo(path.join(tmp, 'nada'), { file: 'TODO.md', line: 1, text: 'x', done: true })).toMatchObject({ ok: false, status: 404 });
  });
});
