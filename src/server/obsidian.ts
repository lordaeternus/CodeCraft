import fs from 'node:fs';
import path from 'node:path';
import type { ObsidianDiaryEntryView, ObsidianProjectView, ObsidianTodoView } from '../shared/types';
import { atomicWriteFileSync } from './fsAtomic';
import { isInside, samePath } from './folders';

const frontmatter = /^---\r?\n([\s\S]*?)^---[ \t]*\r?$/m;
const todoLine = /^- \[([ xX])\] (.+)$/;
const memorySuffix = ' - Memória.md';
const missingMemory = 'Nota de memória não encontrada neste projeto.';
const disabled = 'O cofre Obsidian está desligado ou não foi encontrado. Confira a configuração.';
const staleMemory = 'A memória foi alterada fora da Guarnição. Recarregue e tente de novo.';

const bomMark = '\uFEFF';

/** Bloco de metadados (`[texto completo, miolo]`). O BOM UTF-8 inicial, se houver, conta como parte do texto completo. */
function metadata(markdown: string): [string, string] | null {
  const bom = markdown.startsWith(bomMark) ? bomMark : '';
  const rest = markdown.slice(bom.length);
  const block = rest.startsWith('---') ? frontmatter.exec(rest) : null;
  return block?.index === 0 ? [bom + block[0], block[1]] : null;
}

function field(block: string, key: string): string {
  const raw = (new RegExp(`^${key}:([^\\r\\n]*)`, 'm').exec(block)?.[1] ?? '').trim();
  // YAML: entre aspas duplas, \" e \\ são escapes; entre aspas simples, '' é uma aspa.
  const double = /^"(.*)"$/.exec(raw);
  if (double) return double[1].replace(/\\(["\\])/g, '$1');
  const single = /^'(.*)'$/.exec(raw);
  return single ? single[1].replace(/''/g, "'") : raw;
}

export function parseMemoryMarkdown(markdown: string) {
  const block = metadata(markdown);
  const firstBodyLine = block ? block[0].split('\n').length : 0;
  const summaryLines: string[] = [];
  const stateBullets: string[] = [];
  const todos: ObsidianTodoView[] = [];
  let section = '';
  markdown.replace(/^﻿/, '').split(/\r?\n/).forEach((line, lineIndex) => {
    if (lineIndex < firstBodyLine) return;
    if (line.startsWith('## ')) section = line.slice(3).trim();
    else if (section === 'O projeto') summaryLines.push(line);
    else if (section === 'Estado atual' && line.startsWith('- ') && stateBullets.length < 10) {
      stateBullets.push(line.slice(2).trim());
    } else if (section === 'Pendências') {
      const match = todoLine.exec(line);
      if (match && match[2].trim()) todos.push({ lineIndex, text: match[2].trim(), done: match[1] !== ' ' });
    }
  });
  return {
    localDirectory: field(block?.[1] ?? '', 'diretorio_local'),
    updatedAt: field(block?.[1] ?? '', 'atualizado'),
    summary: summaryLines.join('\n').trim().slice(0, 600),
    stateBullets, todos,
  };
}

export function parseDiaryMarkdown(markdown: string): ObsidianDiaryEntryView[] {
  const body = markdown.slice(metadata(markdown)?.[0].length ?? 0).replace(/^﻿/, '');
  const entries: ObsidianDiaryEntryView[] = [];
  for (const line of body.split(/\r?\n/)) {
    if (line.startsWith('## ') && line.slice(3).trim()) {
      if (entries.length === 5) break;
      entries.push({ heading: line.slice(3).trim(), bullets: [] });
    } else if (line.startsWith('- ')) entries.at(-1)?.bullets.push(line.slice(2).trim());
  }
  return entries;
}

function inside(parent: string, child: string): boolean {
  // isInside compara sem distinguir caixa, como no Windows. Em outros sistemas, preserve a caixa real.
  return isInside(parent, child) && (process.platform === 'win32' || child.startsWith(parent + path.sep));
}

function safePath(base: string, target: string, kind: 'file' | 'directory'): string | null {
  try {
    const real = fs.realpathSync(target);
    if (!inside(base, real)) return null;
    const stat = fs.statSync(real);
    return (kind === 'file' ? stat.isFile() : stat.isDirectory()) ? real : null;
  } catch { return null; }
}

function lookup(vaultPath: string, projectPath: string, projectTitle: string) {
  if (!vaultPath || projectPath.split(/[/\\]/).includes('..')) return null;
  const vault = fs.realpathSync(vaultPath);
  const base = safePath(vault, path.join(vault, '01_Projetos'), 'directory');
  if (!base) return null;
  const projectsDir = base;
  const normalize = (name: string) => name.toLowerCase().replace(/[\s_-]+/g, '');
  const names = [path.basename(projectPath), projectTitle].map(normalize).filter(Boolean);
  let fallback: ReturnType<typeof candidate> | null = null;
  function candidate(folder: string, memoryFile: string, name: string, markdown: string) {
    const noteName = name.slice(0, -memorySuffix.length);
    return { projectsDir, memoryFile, diaryFile: path.join(folder, `${noteName} - Diário.md`), noteName, markdown };
  }
  for (const dir of fs.readdirSync(projectsDir, { withFileTypes: true })) {
    if (!dir.isDirectory()) continue;
    const folder = safePath(projectsDir, path.join(projectsDir, dir.name), 'directory');
    if (!folder) continue;
    for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
      if (!entry.name.endsWith(memorySuffix)) continue;
      const memoryFile = safePath(projectsDir, path.join(folder, entry.name), 'file');
      if (!memoryFile) continue;
      let markdown: string;
      try { markdown = fs.readFileSync(memoryFile, 'utf8'); } catch { continue; }
      const local = field(metadata(markdown)?.[1] ?? '', 'diretorio_local');
      if (local && projectPath && samePath(local, projectPath)) return candidate(folder, memoryFile, entry.name, markdown);
      if (!fallback && names.includes(normalize(dir.name))) fallback = candidate(folder, memoryFile, entry.name, markdown);
    }
  }
  return fallback;
}

function findMemory(vaultPath: string, projectPath: string, projectTitle: string) {
  try { return lookup(vaultPath, projectPath, projectTitle); } catch { return null; }
}

/** O cofre está configurado: o caminho foi preenchido e a pasta existe. */
function vaultConfigured(vaultPath: string): boolean {
  if (!vaultPath) return false;
  try { return fs.statSync(vaultPath).isDirectory(); } catch { return false; }
}

export async function readObsidianProject(vaultPath: string, projectPath: string, projectTitle: string): Promise<ObsidianProjectView> {
  const note = findMemory(vaultPath, projectPath, projectTitle);
  const configured = vaultConfigured(vaultPath);
  if (!note) return {
    configured, found: false, available: false, vaultPath, noteName: '', updatedAt: '', summary: '', stateBullets: [], todos: [], diary: [],
    hasDiary: false, reason: configured ? missingMemory : disabled,
  };
  const { updatedAt, summary, stateBullets, todos } = parseMemoryMarkdown(note.markdown);
  const diaryFile = safePath(note.projectsDir, note.diaryFile, 'file');
  let diary: ObsidianDiaryEntryView[] = [];
  let hasDiary = false;
  if (diaryFile) {
    try { diary = parseDiaryMarkdown(fs.readFileSync(diaryFile, 'utf8')); hasDiary = true; } catch { /* Diário indisponível. */ }
  }
  return { configured, found: true, available: true, vaultPath, noteName: note.noteName, updatedAt, summary, stateBullets, todos, diary, hasDiary };
}

type MutationResult = { ok: true } | { ok: false; status: number; error: string };
/** Data local (o cofre usa o dia do relógio local, não o de Greenwich). */
export const dateOf = (now: Date) =>
  `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
const newlineOf = (markdown: string) => markdown.match(/\r?\n/)?.[0] ?? '\n';

function updateDate(markdown: string, date: string): string {
  const block = metadata(markdown);
  if (!block) return markdown;
  return block[0].replace(/^atualizado:[^\r\n]*/m, `atualizado: ${date}`) + markdown.slice(block[0].length);
}

function atomicWrite(base: string, file: string, original: string, markdown: string): boolean {
  if (safePath(base, file, 'file') !== file || fs.readFileSync(file, 'utf8') !== original) return false;
  const mode = fs.statSync(file).mode & 0o777;
  atomicWriteFileSync(file, markdown);
  try { fs.chmodSync(file, mode); } catch { /* o sistema pode não aceitar permissões (ex.: Windows) */ }
  return true;
}

export function toggleObsidianTodo(vaultPath: string, projectPath: string, projectTitle: string, input: ObsidianTodoView): MutationResult {
  const note = findMemory(vaultPath, projectPath, projectTitle);
  const file = note && safePath(note.projectsDir, note.memoryFile, 'file');
  if (!note || !file) return { ok: false, status: 404, error: vaultPath ? missingMemory : disabled };
  const markdown = fs.readFileSync(file, 'utf8');
  const lines = markdown.split(/(\r?\n)/);
  const index = input.lineIndex * 2;
  const match = todoLine.exec(lines[index] ?? '');
  if (!match || match[2].trim() !== input.text || !parseMemoryMarkdown(markdown).todos.some(todo => todo.lineIndex === input.lineIndex)) {
    return { ok: false, status: 409, error: staleMemory };
  }
  lines[index] = `- [${input.done ? 'x' : ' '}] ${match[2]}`;
  if (!atomicWrite(note.projectsDir, file, markdown, updateDate(lines.join(''), dateOf(new Date())))) {
    return { ok: false, status: 409, error: staleMemory };
  }
  return { ok: true };
}

export function appendObsidianDiary(vaultPath: string, projectPath: string, projectTitle: string,
  input: { title: string; summary: string; now?: Date }): MutationResult {
  const title = input.title.replace(/[\r\n\u2028\u2029]+/g, ' ').trim();
  const summary = input.summary.trim();
  if (!title || title.length > 120 || !summary || summary.length > 3000) {
    return { ok: false, status: 400, error: 'Informe um título de até 120 caracteres e um resumo de até 3.000 caracteres.' };
  }
  if (!vaultPath) return { ok: false, status: 404, error: disabled };
  const note = findMemory(vaultPath, projectPath, projectTitle);
  const file = note && safePath(note.projectsDir, note.diaryFile, 'file');
  if (!note || !file) return { ok: false, status: 404, error: 'Arquivo de Diário não encontrado neste projeto.' };
  const date = dateOf(input.now ?? new Date());
  const markdown = fs.readFileSync(file, 'utf8');
  const eol = newlineOf(markdown);
  const bodyStart = metadata(markdown)?.[0].length ?? (markdown.startsWith(bomMark) ? bomMark.length : 0);
  const body = markdown.slice(bodyStart);
  const heading = /^## /m.exec(body);
  const intro = /^.*mais recente no topo.*(?:\r?\n|$)/im.exec(body.slice(0, heading?.index));
  const offset = bodyStart + (intro ? intro.index + intro[0].length : heading?.index ?? body.length);
  const before = markdown.slice(0, offset);
  const after = markdown.slice(offset);
  const bullets = summary.split(/\r\n|[\n\r\u2028\u2029]/).map(line => line.trim()).filter(Boolean);
  const entry = [`## ${date} — ${title}`, ...bullets.map(line => /^-\s+\S/.test(line) ? line : `- ${line}`)].join(eol);
  const paddingBefore = !before.replace(bomMark, '') || /\n\r?\n$/.test(before) ? '' : before.endsWith('\n') ? eol : eol + eol;
  const paddingAfter = after && !/^\r?\n/.test(after) ? eol : '';
  const updated = updateDate(before + paddingBefore + entry + eol + paddingAfter + after, date);
  if (!atomicWrite(note.projectsDir, file, markdown, updated)) {
    return { ok: false, status: 409, error: 'O Diário foi alterado fora da Guarnição. Recarregue e tente de novo.' };
  }
  return { ok: true };
}
