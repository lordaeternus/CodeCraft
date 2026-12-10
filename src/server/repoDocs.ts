import fs from 'node:fs';
import path from 'node:path';
import type { RepoDocEntryView, RepoDocFileView, RepoDocsView, RepoTodoView } from '../shared/types';
import { atomicWriteFileSync } from './fsAtomic';
import { isInside } from './folders';

/** Arquivos Markdown aceitos na raiz do repositório (a comparação ignora maiúsculas, como o sistema de arquivos do Windows). */
export const ROOT_DOCS = ['README.md', 'AGENTS.md', 'CLAUDE.md', 'TODO.md', 'ROADMAP.md', 'CONTRIBUTING.md'] as const;
export const MAX_DOC_BYTES = 256 * 1024;
export const MAX_DOCS_FILES = 25;
const MAX_FILE_NAME = 200;
const rootNames = new Set(ROOT_DOCS.map(name => name.toLowerCase()));

const noRepository = 'A pasta do projeto não está disponível.';
const staleDoc = 'O documento foi alterado fora do CodeCraft. Recarregue a lista e tente de novo.';
const staleLine = 'Essa tarefa mudou no arquivo desde a última leitura. Recarregue a lista e tente de novo.';

/** Linha de tarefa Markdown: `- [ ] texto`, `* [x] texto`, com ou sem indentação. */
const todoLine = /^[ \t]*[-*] \[([ xX])\] (.*\S.*)$/;
const toggleLine = /^(﻿?[ \t]*[-*] \[)([ xX])(\] .*\S.*)$/;
// CommonMark: a info string de uma cerca de crases não pode ter crases (```foo``` é código em linha, não bloco).
const fenceOpen = /^ {0,3}(`{3,}(?=[^`]*$)|~{3,})/;
const fenceClose = /^ {0,3}(`{3,}|~{3,})\s*$/;

type Failure = { ok: false; status: number; error: string };
export type RepoDocResult<T> = ({ ok: true } & T) | Failure;

const fail = (status: number, error: string): Failure => ({ ok: false, status, error });

/** Raiz real do repositório (resolve links simbólicos); `null` se a pasta não existir. */
function realRoot(projectPath: string): string | null {
  if (!projectPath) return null;
  try {
    const real = fs.realpathSync(projectPath);
    return fs.statSync(real).isDirectory() ? real : null;
  } catch { return null; }
}

/** Mesma regra do cofre Obsidian: `isInside` ignora a caixa; fora do Windows a caixa real também vale. */
function inside(root: string, target: string): boolean {
  return isInside(root, target) && (process.platform === 'win32' || target.startsWith(root + path.sep));
}

/** `file` precisa ser `NOME.md` da lista da raiz ou `docs/NOME.md` (1 nível). Devolve o motivo da recusa ou `null`. */
export function invalidDocName(file: unknown): string | null {
  if (typeof file !== 'string' || !file || file.length > MAX_FILE_NAME) return 'Informe o documento a abrir.';
  // Também recusa `:` (fluxos alternativos do NTFS, letras de unidade) e caracteres de controle.
  if (/[\x00-\x1f:*?"<>|\\]/.test(file) || file.startsWith('/') || path.isAbsolute(file) || path.win32.isAbsolute(file)) {
    return 'Caminho de documento inválido.';
  }
  const parts = file.split('/');
  if (parts.some(part => !part || part === '.' || part === '..')) return 'Caminho de documento inválido.';
  if (!file.toLowerCase().endsWith('.md')) return 'Só é possível abrir arquivos Markdown (.md).';
  if (parts.length === 1 && rootNames.has(file.toLowerCase())) return null;
  if (parts.length === 2 && parts[0] === 'docs' && !parts[1].startsWith('.') && parts[1].length > 3) return null;
  return 'Esse documento não está na lista permitida (README, AGENTS, CLAUDE, TODO, ROADMAP, CONTRIBUTING e docs/*.md).';
}

/** Divide em linhas mantendo os separadores (posições pares = texto, ímpares = `\r\n` ou `\n`), para regravar sem mudar o fim de linha. */
const splitKeepingEol = (markdown: string) => markdown.split(/(\r\n|\n)/);

/** Extrai as tarefas de um documento, ignorando blocos de código cercados. */
export function extractChecklist(file: string, markdown: string): RepoTodoView[] {
  const lines = splitKeepingEol(markdown);
  const todos: RepoTodoView[] = [];
  let fence: { char: string; length: number } | null = null;
  for (let index = 0; index < lines.length; index += 2) {
    const line = index === 0 ? lines[index].replace(/^﻿/, '') : lines[index];
    if (fence) {
      const close = fenceClose.exec(line);
      if (close && close[1][0] === fence.char && close[1].length >= fence.length) fence = null;
      continue;
    }
    const open = fenceOpen.exec(line);
    if (open) { fence = { char: open[1][0], length: open[1].length }; continue; }
    const match = todoLine.exec(line);
    if (match) todos.push({ file, lineNumber: index / 2 + 1, text: match[2].trim(), done: match[1] !== ' ' });
  }
  return todos;
}

function titleOf(file: string, markdown: string): string {
  let fence = false;
  for (const raw of markdown.replace(/^﻿/, '').split(/\r?\n/)) {
    if (fenceOpen.test(raw)) { fence = !fence; continue; }
    const heading = !fence && /^ {0,3}#{1,2}\s+(\S.*?)\s*#*\s*$/.exec(raw);
    if (heading) return heading[1].slice(0, 120);
  }
  return path.posix.basename(file, path.posix.extname(file));
}

interface ResolvedDoc { real: string; sizeBytes: number }

/** Resolve `file` dentro da raiz: nome permitido, `realpath` dentro da raiz real, arquivo comum de até 256 KB. */
function resolveDoc(rootReal: string, file: unknown): RepoDocResult<ResolvedDoc & { file: string }> {
  const invalid = invalidDocName(file);
  if (invalid || typeof file !== 'string') return fail(400, invalid ?? 'Informe o documento a abrir.');
  let real: string;
  try { real = fs.realpathSync(path.join(rootReal, ...file.split('/'))); }
  catch { return fail(404, 'Documento não encontrado.'); }
  if (!inside(rootReal, real)) return fail(403, 'Esse documento aponta para fora da pasta do projeto.');
  let stat: fs.Stats;
  try { stat = fs.statSync(real); } catch { return fail(404, 'Documento não encontrado.'); }
  if (!stat.isFile()) return fail(400, 'Esse caminho não é um arquivo.');
  if (stat.size > MAX_DOC_BYTES) return fail(413, 'O documento passa de 256 KB e não pode ser aberto aqui.');
  return { ok: true, file, real, sizeBytes: stat.size };
}

function candidates(rootReal: string): string[] {
  const names: string[] = [];
  try {
    const present = fs.readdirSync(rootReal, { withFileTypes: true });
    for (const name of ROOT_DOCS) {
      const entry = present.find(item => item.name.toLowerCase() === name.toLowerCase() && !item.isDirectory());
      if (entry) names.push(entry.name);
    }
  } catch { /* raiz ilegível: a lista fica vazia */ }
  try {
    const docs = fs.readdirSync(path.join(rootReal, 'docs'), { withFileTypes: true })
      .filter(entry => !entry.isDirectory() && entry.name.toLowerCase().endsWith('.md') && !entry.name.startsWith('.'))
      .map(entry => `docs/${entry.name}`)
      .sort((a, b) => a < b ? -1 : a > b ? 1 : 0);
    names.push(...docs);
  } catch { /* sem docs/ */ }
  return names;
}

/** Lista os documentos permitidos do repositório e as tarefas encontradas neles. Links para fora e arquivos grandes demais são ignorados. */
export function readRepoDocs(projectPath: string): RepoDocsView {
  const root = realRoot(projectPath);
  if (!root) return { available: false, docs: [], todos: [], reason: noRepository };
  const docs: RepoDocEntryView[] = [];
  const todos: RepoTodoView[] = [];
  let fromDocsDir = 0;
  for (const file of candidates(root)) {
    const inDocs = file.startsWith('docs/');
    if (inDocs && fromDocsDir >= MAX_DOCS_FILES) break;
    const resolved = resolveDoc(root, file);
    if (!resolved.ok) continue;
    let markdown: string;
    try { markdown = fs.readFileSync(resolved.real, 'utf8'); } catch { continue; }
    const found = extractChecklist(file, markdown);
    if (inDocs) fromDocsDir++;
    docs.push({ file, title: titleOf(file, markdown), sizeBytes: resolved.sizeBytes,
      todosOpen: found.filter(todo => !todo.done).length, todosDone: found.filter(todo => todo.done).length });
    todos.push(...found);
  }
  return { available: true, docs, todos, ...(docs.length === 0 && { reason: 'Nenhum README, AGENTS, CLAUDE, TODO ou docs/*.md encontrado neste projeto.' }) };
}

/** Lê o Markdown de um documento permitido do repositório. */
export function readRepoDocFile(projectPath: string, file: unknown): RepoDocResult<{ doc: RepoDocFileView }> {
  const root = realRoot(projectPath);
  if (!root) return fail(404, noRepository);
  const resolved = resolveDoc(root, file);
  if (!resolved.ok) return resolved;
  try {
    return { ok: true, doc: { file: resolved.file, markdown: fs.readFileSync(resolved.real, 'utf8'), sizeBytes: resolved.sizeBytes } };
  } catch { return fail(404, 'Documento não encontrado.'); }
}

/**
 * Marca ou desmarca uma tarefa. Só grava se a linha `line` (1-based) ainda for exatamente uma tarefa com o mesmo `text`;
 * troca apenas o marcador, preserva BOM e o fim de linha (CRLF/LF) e grava de forma atômica.
 */
export function toggleRepoDocTodo(projectPath: string, input: { file: unknown; line: number; text: string; done: boolean }): RepoDocResult<{ todo: RepoTodoView }> {
  const root = realRoot(projectPath);
  if (!root) return fail(404, noRepository);
  const resolved = resolveDoc(root, input.file);
  if (!resolved.ok) return resolved;
  let markdown: string;
  try { markdown = fs.readFileSync(resolved.real, 'utf8'); } catch { return fail(404, 'Documento não encontrado.'); }
  const lines = splitKeepingEol(markdown);
  const index = (input.line - 1) * 2;
  const current = extractChecklist(resolved.file, markdown).find(todo => todo.lineNumber === input.line);
  const match = toggleLine.exec(lines[index] ?? '');
  if (!current || !match || current.text !== input.text.trim()) return fail(409, staleLine);
  const todo: RepoTodoView = { ...current, done: input.done };
  if (current.done === input.done) return { ok: true, todo };
  lines[index] = `${match[1]}${input.done ? 'x' : ' '}${match[3]}`;
  const next = lines.join('');
  // Uma alteração externa entre a leitura e a gravação é conflito: nunca sobrescreve o trabalho de outra pessoa.
  try {
    if (fs.readFileSync(resolved.real, 'utf8') !== markdown) return fail(409, staleDoc);
    const mode = fs.statSync(resolved.real).mode & 0o777;
    atomicWriteFileSync(resolved.real, next);
    try { fs.chmodSync(resolved.real, mode); } catch { /* o sistema pode não aceitar permissões (ex.: Windows) */ }
  } catch { return fail(500, 'Não foi possível gravar o documento.'); }
  return { ok: true, todo };
}
