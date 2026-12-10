import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { appendObsidianDiary, dateOf, parseDiaryMarkdown, parseMemoryMarkdown, readObsidianProject, toggleObsidianTodo } from './obsidian';

let tmp: string;
let vault: string;
let projects: string;
let workspace: string;
const title = 'Meu Projeto';

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'guarnicao-test-'));
  vault = path.join(tmp, 'cofre');
  projects = path.join(vault, '01_Projetos');
  workspace = path.join(tmp, 'meu-projeto');
  fs.mkdirSync(projects, { recursive: true });
});
afterEach(() => { fs.rmSync(tmp, { recursive: true, force: true }); });

function memory(folder: string, markdown: string, diary?: string) {
  const dir = path.join(projects, folder);
  const file = path.join(dir, `${folder} - Memória.md`);
  const diaryFile = path.join(dir, `${folder} - Diário.md`);
  fs.mkdirSync(dir);
  fs.writeFileSync(file, markdown);
  if (diary !== undefined) fs.writeFileSync(diaryFile, diary);
  return { file, diaryFile };
}

const sample = [
  '---', 'atualizado: 2000-01-01', '---', '# Memória', '## O projeto', '', 'Primeiro parágrafo.', '',
  'Segundo parágrafo.', '## Estado atual', '- Em revisão', '## Pendências', '- [ ] Revisar  ', '- [X] Conferir',
  '## Outra seção', '- [ ] Revisar', '',
];

test('prioriza diretorio_local sem distinguir caixa e usa nome normalizado como fallback', async () => {
  memory('Meu_Projeto', '## O projeto\nFallback');
  memory('Outra Nota', `---\ndiretorio_local: '${workspace.toUpperCase()}'\n---\n## O projeto\nPreferido`);
  expect(await readObsidianProject(vault, workspace, title)).toMatchObject({ available: true, noteName: 'Outra Nota', summary: 'Preferido' });
  expect(await readObsidianProject(vault, path.join(tmp, 'principal'), title)).toMatchObject({ available: true, noteName: 'Meu_Projeto' });
  expect(await readObsidianProject(vault, path.join(tmp, 'meu_projeto'), 'Nome diferente')).toMatchObject({ available: true, noteName: 'Meu_Projeto' });
});

test('extrai as seções, índices originais e limites de exibição', () => {
  expect(parseMemoryMarkdown(sample.join('\r\n'))).toEqual({
    localDirectory: '', updatedAt: '2000-01-01', summary: 'Primeiro parágrafo.\n\nSegundo parágrafo.', stateBullets: ['Em revisão'],
    todos: [{ lineIndex: 12, text: 'Revisar', done: false }, { lineIndex: 13, text: 'Conferir', done: true }],
  });
  const large = parseMemoryMarkdown(`## O projeto\n${'a'.repeat(700)}\n## Estado atual\n${'- Item\n'.repeat(11)}`);
  expect(large.summary).toHaveLength(600);
  expect(large.stateBullets).toHaveLength(10);
  const diary = parseDiaryMarkdown('## 2026-12-05 · Revisão\n- Primeiro\n- Segundo\n' + '## Entrada antiga\n- Anotação\n'.repeat(5));
  expect(diary).toHaveLength(5);
  expect(diary[0]).toEqual({ heading: '2026-12-05 · Revisão', bullets: ['Primeiro', 'Segundo'] });
  expect(diary[4].bullets).toEqual(['Anotação']);
});

test.each(['\r\n', '\n'])('altera só a pendência e a data, preservando o fim de linha %j', eol => {
  const { file } = memory('Meu Projeto', sample.join(eol));
  const input = { lineIndex: 12, text: 'Revisar', done: true };
  expect(toggleObsidianTodo(vault, workspace, title, { ...input, text: 'Texto antigo' })).toMatchObject({ ok: false, status: 409 });
  expect(toggleObsidianTodo(vault, workspace, title, { ...input, lineIndex: 15 })).toMatchObject({ ok: false, status: 409 });
  expect(fs.readFileSync(file, 'utf8')).toBe(sample.join(eol));
  const dates = [dateOf(new Date())];
  expect(toggleObsidianTodo(vault, workspace, title, input)).toEqual({ ok: true });
  dates.push(dateOf(new Date()));
  const changed = fs.readFileSync(file, 'utf8');
  const expected = sample.slice();
  expected[12] = '- [x] Revisar  ';
  expect(dates.some(date => {
    expected[1] = `atualizado: ${date}`;
    return changed === expected.join(eol);
  })).toBe(true);
  expect(fs.readdirSync(path.dirname(file))).toEqual([path.basename(file)]);
});

test('insere o registro após a introdução, preserva o histórico e atualiza a data do Diário', async () => {
  const old = '## 2000-01-01 — Anterior\r\n- Não apagar.\r\n';
  const intro = '# Meu Projeto — Diário\r\n\r\nUma entrada curta por sessão (mais recente no topo).\r\n';
  const { diaryFile } = memory('Meu Projeto', sample.join('\r\n'), `---\r\natualizado: 2000-01-01\r\n---\r\n${intro}\r\n${old}`);
  expect(appendObsidianDiary(vault, workspace, title, { title: 'Nova\nentrada', summary: 'Primeiro\r\n\r\n## Segundo', now: new Date(2026, 11, 5, 23, 30) })).toEqual({ ok: true });
  expect(fs.readFileSync(diaryFile, 'utf8')).toBe(`---\r\natualizado: 2026-12-05\r\n---\r\n${intro}\r\n## 2026-12-05 — Nova entrada\r\n- Primeiro\r\n- ## Segundo\r\n\r\n${old}`);
  expect(await readObsidianProject(vault, workspace, title)).toMatchObject({ hasDiary: true, diary: [
    { heading: '2026-12-05 — Nova entrada', bullets: ['Primeiro', '## Segundo'] }, { heading: '2000-01-01 — Anterior', bullets: ['Não apagar.'] },
  ] });
});

test('recusa travessia e notas apontando para fora de 01_Projetos', async () => {
  const { file, diaryFile } = memory('Meu Projeto', sample.join('\n'));
  // Junctions exercitam realpath no Windows sem depender do privilégio de symlinks de arquivos.
  const outsideDir = path.join(tmp, 'fora');
  fs.mkdirSync(outsideDir);
  fs.writeFileSync(path.join(outsideDir, 'Atalho - Memória.md'), '## O projeto\nNão ler.');
  fs.symlinkSync(outsideDir, path.join(projects, 'Atalho'), 'junction');
  expect(await readObsidianProject(vault, path.join(tmp, 'atalho'), 'Atalho')).toMatchObject({ available: false });
  const linkedVault = path.join(tmp, 'cofre-atalho');
  fs.mkdirSync(linkedVault);
  fs.symlinkSync(outsideDir, path.join(linkedVault, '01_Projetos'), 'junction');
  expect(await readObsidianProject(linkedVault, path.join(tmp, 'atalho'), 'Atalho')).toMatchObject({ available: false });
  const traversal = `${workspace}${path.sep}..${path.sep}meu-projeto`;
  expect(toggleObsidianTodo(vault, traversal, title, { lineIndex: 12, text: 'Revisar', done: true })).toMatchObject({ status: 404 });
  expect(appendObsidianDiary(vault, traversal, title, { title: 'Registro', summary: 'Anotação' })).toMatchObject({ status: 404 });
  expect(fs.readFileSync(file, 'utf8')).toBe(sample.join('\n'));
  expect(fs.existsSync(diaryFile)).toBe(false);
  expect(await readObsidianProject('', workspace, title)).toMatchObject({ available: false, reason: expect.stringContaining('desligado') });
});

test('lê o metadata de um arquivo com BOM UTF-8 e o preserva ao gravar', async () => {
  const bom = '\uFEFF';
  const text = sample.slice(3).join('\r\n');
  const { file, diaryFile } = memory('Meu Projeto', `${bom}---\r\ndiretorio_local: ${workspace}\r\natualizado: 2000-01-01\r\n---\r\n${text}`,
    `${bom}---\r\natualizado: 2000-01-01\r\n---\r\n# Diário\r\n\r\n## 2000-01-01 — Anterior\r\n- Antes\r\n`);
  expect(parseMemoryMarkdown(`${bom}---\natualizado: 2026-01-02\ndiretorio_local: "C:\\\\Meus ProjetosExemplo\\\\App"\n---\n## O projeto\nResumo`)).toMatchObject({
    updatedAt: '2026-01-02', localDirectory: 'C:\\Meus ProjetosExemplo\\App', summary: 'Resumo',
  });
  expect(parseMemoryMarkdown(`${bom}## O projeto\nSem metadata`).summary).toBe('Sem metadata');
  expect(parseDiaryMarkdown(`${bom}## 2026-01-01 — Sem metadata\n- Item`)).toEqual([{ heading: '2026-01-01 — Sem metadata', bullets: ['Item'] }]);
  // O diretorio_local do arquivo com BOM é encontrado (antes, o BOM escondia todo o bloco).
  expect(await readObsidianProject(vault, workspace, 'Título que não bate')).toMatchObject({ available: true, noteName: 'Meu Projeto', stateBullets: ['Em revisão'] });
  expect(toggleObsidianTodo(vault, workspace, title, { lineIndex: 13, text: 'Revisar', done: true })).toEqual({ ok: true });
  const changed = fs.readFileSync(file, 'utf8');
  expect(changed.startsWith(`${bom}---\r\ndiretorio_local: ${workspace}\r\natualizado: `)).toBe(true);
  expect(changed).toContain('\r\n- [x] Revisar  \r\n');
  expect(changed.match(/\uFEFF/g)).toHaveLength(1);
  expect(appendObsidianDiary(vault, workspace, title, { title: 'Com BOM', summary: 'Nota', now: new Date(2026, 11, 5, 10) })).toEqual({ ok: true });
  const diary = fs.readFileSync(diaryFile, 'utf8');
  expect(diary).toBe(`${bom}---\r\natualizado: 2026-12-05\r\n---\r\n# Diário\r\n\r\n## 2026-12-05 — Com BOM\r\n- Nota\r\n\r\n## 2000-01-01 — Anterior\r\n- Antes\r\n`);
  expect(diary.match(/\uFEFF/g)).toHaveLength(1);
});

test('Diário com BOM e sem metadata recebe a entrada antes do histórico, sem duplicar o BOM', () => {
  const { diaryFile } = memory('Meu Projeto', sample.join('\n'), '\uFEFF## 2000-01-01 — Anterior\n- Antes\n');
  expect(appendObsidianDiary(vault, workspace, title, { title: 'Nova', summary: 'Texto', now: new Date(2026, 11, 5, 10) })).toEqual({ ok: true });
  expect(fs.readFileSync(diaryFile, 'utf8')).toBe('\uFEFF## 2026-12-05 — Nova\n- Texto\n\n## 2000-01-01 — Anterior\n- Antes\n');
});

test('desescapa \\" e \\\\ em YAML com aspas duplas e trata aspas simples', () => {
  const meta = (value: string) => parseMemoryMarkdown(`---\ndiretorio_local: ${value}\n---\n`).localDirectory;
  expect(meta('"C:\\\\Users\\\\Eu\\\\Meu \\"App\\""')).toBe('C:\\Users\\Eu\\Meu "App"');
  expect(meta('"caminho/com \\\\ barra"')).toBe('caminho/com \\ barra');
  expect(meta("'C:\\Users\\Eu'")).toBe('C:\\Users\\Eu');
  expect(meta("'It''s'")).toBe("It's");
  expect(meta('sem aspas \\"fica\\"')).toBe('sem aspas \\"fica\\"');
  expect(meta('"  espaço  "')).toBe('  espaço  ');
});

test('o diretorio_local escapado em YAML é casado com a pasta real do projeto', async () => {
  memory('Escapado', `---\ndiretorio_local: "${workspace.replace(/\\/g, '\\\\')}"\n---\n## O projeto\nAchou`);
  expect(await readObsidianProject(vault, workspace, 'Nome sem relação')).toMatchObject({ available: true, summary: 'Achou' });
});

test.each(['\r\n', '\n'])('no Diário, linhas que já começam com "- " não viram "- - " e o fim de linha nunca vira \\r\\r\\n (%j)', eol => {
  const old = `## 2000-01-01 — Anterior${eol}- Não apagar.${eol}`;
  const intro = `# Meu Projeto — Diário${eol}${eol}Uma entrada curta por sessão (mais recente no topo).${eol}`;
  const { diaryFile } = memory('Meu Projeto', sample.join(eol), `${intro}${eol}${old}`);
  const summary = ['- Já é item', 'Texto solto', '-  Item com espaços', '-sem espaço', '- ', '- - Aninhado', '\r\r\nDepois de CR duplo', '* Outro marcador'].join('\r\n');
  expect(appendObsidianDiary(vault, workspace, title, { title: 'Entrada\r\ncom quebra', summary, now: new Date(2026, 11, 5, 23, 30) })).toEqual({ ok: true });
  const written = fs.readFileSync(diaryFile, 'utf8');
  expect(written).toBe([
    `${intro}${eol}## 2026-12-05 — Entrada com quebra`, '- Já é item', '- Texto solto', '-  Item com espaços', '- -sem espaço', '- -', '- - Aninhado',
    '- Depois de CR duplo', `- * Outro marcador${eol}${eol}${old}`,
  ].join(eol));
  expect(written).not.toContain('- - Já');
  expect(written).not.toContain('\r\r');
  expect(eol === '\n' ? written.includes('\r') : written.replace(/\r\n/g, '').includes('\r')).toBe(false);
});

test('informa se o cofre está configurado e se a nota do projeto foi encontrada', async () => {
  expect(await readObsidianProject('', workspace, title)).toMatchObject({ configured: false, found: false, available: false });
  expect(await readObsidianProject(path.join(tmp, 'nao-existe'), workspace, title)).toMatchObject({ configured: false, found: false, reason: expect.stringContaining('desligado') });
  expect(await readObsidianProject(vault, workspace, title)).toMatchObject({ configured: true, found: false, available: false, reason: expect.stringContaining('não encontrada') });
  memory('Meu Projeto', sample.join('\n'));
  expect(await readObsidianProject(vault, workspace, title)).toMatchObject({ configured: true, found: true, available: true });
});

test('usa a data local, não a de Greenwich, à noite no Brasil', () => {
  expect(dateOf(new Date(2026, 11, 5, 23, 30))).toBe('2026-12-05');
  expect(dateOf(new Date(2026, 0, 9, 0, 5))).toBe('2026-01-09');
});
