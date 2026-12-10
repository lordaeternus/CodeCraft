import { Fragment, memo, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { safeExternalHref } from '../shared/urls';

// Renderizador de markdown próprio e seguro: o texto vira uma árvore de dados (parseMarkdown)
// e a árvore vira elementos React. Nunca gera HTML em string.

export type Inline =
  | { type: 'text'; text: string }
  | { type: 'br' }
  | { type: 'code'; text: string }
  | { type: 'strong'; children: Inline[] }
  | { type: 'em'; children: Inline[] }
  | { type: 'link'; href: string; children: Inline[] };

export interface ListItem { content: Inline[]; blocks: Block[] }

export type Block =
  | { type: 'heading'; level: number; content: Inline[] }
  | { type: 'paragraph'; content: Inline[] }
  | { type: 'list'; ordered: boolean; start: number; items: ListItem[] }
  | { type: 'quote'; blocks: Block[] }
  | { type: 'code'; text: string; lang: string }
  | { type: 'table'; headers: Inline[][]; alignments: ('left' | 'center' | 'right')[]; rows: Inline[][][] }
  | { type: 'rule' };

const MAX_INLINE_DEPTH = 6;
const MAX_BLOCK_DEPTH = 4;
const MAX_LABEL = 500;
const MAX_URL = 2000;

const isSpace = (char: string | undefined) => char === undefined || /\s/.test(char);
const isWordChar = (char: string | undefined) => char !== undefined && /[\p{L}\p{N}]/u.test(char);
// Mesma validação central dos links externos: só http/https, sem caracteres de controle (que o \S deixava passar).
const isSafeUrl = (url: string) => safeExternalHref(url, ['http:', 'https:']) !== null;

function runLength(source: string, index: number): number {
  const char = source[index];
  let end = index;
  while (source[end] === char) end++;
  return end - index;
}

function matchLink(source: string, start: number): { label: string; url: string; end: number } | null {
  let depth = 0;
  let index = start;
  const labelLimit = Math.min(source.length, start + MAX_LABEL);
  for (; index < labelLimit; index++) {
    const char = source[index];
    if (char === '\n') return null;
    if (char === '[') depth++;
    else if (char === ']' && --depth === 0) break;
  }
  if (index >= labelLimit || source[index] !== ']' || source[index + 1] !== '(') return null;
  const label = source.slice(start + 1, index);
  if (!label.trim()) return null;
  let parens = 1;
  let end = index + 2;
  const urlLimit = Math.min(source.length, end + MAX_URL);
  for (; end < urlLimit; end++) {
    const char = source[end];
    if (/\s/.test(char)) return null;
    if (char === '(') parens++;
    else if (char === ')' && --parens === 0) break;
  }
  if (end >= urlLimit || source[end] !== ')') return null;
  return { label, url: source.slice(index + 2, end), end: end + 1 };
}

export function parseInline(source: string, depth = 0): Inline[] {
  const out: Inline[] = [];
  let text = '';
  const flush = () => {
    if (text) out.push({ type: 'text', text });
    text = '';
  };
  // Buscas que falharam a partir de uma posição também falham a partir de qualquer posição depois dela.
  const noCode = new Map<number, number>();
  const noClose = new Map<string, number>();

  const findCodeEnd = (from: number, length: number): number => {
    const failed = noCode.get(length);
    if (failed !== undefined && failed <= from) return -1;
    let index = from;
    while (index < source.length) {
      const tick = source.indexOf('`', index);
      if (tick < 0) break;
      const run = runLength(source, tick);
      if (run === length) return tick;
      index = tick + run;
    }
    noCode.set(length, Math.min(failed ?? Infinity, from));
    return -1;
  };

  const findClose = (from: number, char: string, length: number): number => {
    const key = char + length;
    const failed = noClose.get(key);
    if (failed !== undefined && failed <= from) return -1;
    let index = from;
    while (index < source.length) {
      const current = source[index];
      if (current === '`') {
        const run = runLength(source, index);
        const end = findCodeEnd(index + run, run);
        index = end < 0 ? index + run : end + run;
      } else if (current === char) {
        const run = runLength(source, index);
        if (run === length && index > from && !isSpace(source[index - 1]) && !isWordChar(source[index + run])) return index;
        index += run;
      } else {
        index++;
      }
    }
    noClose.set(key, Math.min(failed ?? Infinity, from));
    return -1;
  };

  let index = 0;
  while (index < source.length) {
    const char = source[index];
    if (char === '\n') {
      flush();
      out.push({ type: 'br' });
      index++;
    } else if (char === '`') {
      const run = runLength(source, index);
      const end = findCodeEnd(index + run, run);
      if (end >= 0) {
        flush();
        let code = source.slice(index + run, end).replace(/\n/g, ' ');
        if (code.length > 2 && code.startsWith(' ') && code.endsWith(' ') && code.trim()) code = code.slice(1, -1);
        out.push({ type: 'code', text: code });
        index = end + run;
      } else {
        text += source.slice(index, index + run);
        index += run;
      }
    } else if (char === '[' && depth < MAX_INLINE_DEPTH) {
      const link = matchLink(source, index);
      if (link) {
        flush();
        const children = parseInline(link.label, depth + 1);
        // Só http(s) vira link; qualquer outro destino fica apenas com o texto do rótulo.
        if (isSafeUrl(link.url)) out.push({ type: 'link', href: link.url, children });
        else out.push(...children);
        index = link.end;
      } else {
        text += char;
        index++;
      }
    } else if ((char === '*' || char === '_') && depth < MAX_INLINE_DEPTH) {
      const run = runLength(source, index);
      const previous = source[index - 1];
      if (run <= 3 && !isSpace(source[index + run]) && !isWordChar(previous) && previous !== '\\' && previous !== '/') {
        const end = findClose(index + run, char, run);
        if (end >= 0) {
          flush();
          const inner = parseInline(source.slice(index + run, end), depth + 1);
          if (run === 1) out.push({ type: 'em', children: inner });
          else if (run === 2) out.push({ type: 'strong', children: inner });
          else out.push({ type: 'strong', children: [{ type: 'em', children: inner }] });
          index = end + run;
          continue;
        }
      }
      text += source.slice(index, index + run);
      index += run;
    } else {
      text += char;
      index++;
    }
  }
  flush();
  return out;
}

const fenceRe = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const closeFenceRe = /^ {0,3}(`{3,}|~{3,})\s*$/;
const headingRe = /^ {0,3}(#{1,6})\s+(\S.*)$/;
const ruleRe = /^ {0,3}([-*_])(?:\s*\1){2,}\s*$/;
const quoteRe = /^ {0,3}>/;
const bulletRe = /^( *)[-*+]\s+(\S.*)$/;
const numberedRe = /^( *)(\d{1,9})[.)]\s+(\S.*)$/;

interface Marker { indent: number; ordered: boolean; number: number; content: string }

function listMarker(line: string): Marker | null {
  const bullet = bulletRe.exec(line);
  if (bullet && !ruleRe.test(line)) return { indent: bullet[1].length, ordered: false, number: 1, content: bullet[2].trim() };
  const numbered = numberedRe.exec(line);
  if (numbered) return { indent: numbered[1].length, ordered: true, number: Number(numbered[2]), content: numbered[3].trim() };
  return null;
}

function isFenceOpen(line: string): boolean {
  const fence = fenceRe.exec(line);
  return !!fence && !(fence[1][0] === '`' && fence[2].includes('`'));
}

const isBlockStart = (line: string) =>
  isFenceOpen(line) || headingRe.test(line) || ruleRe.test(line) || quoteRe.test(line) || listMarker(line) !== null;

const indentOf = (line: string) => line.length - line.trimStart().length;
const tableDivider = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;

function tableCells(line: string): string[] | null {
  const source = line.trim();
  const cells: string[] = [];
  let cell = '';
  for (let i = 0; i < source.length; i++) {
    const char = source[i];
    if (char === '`') {
      // Um | dentro de um trecho de código não divide a célula; ali só o \| escapado vira |.
      const run = runLength(source, i);
      let close = -1;
      for (let probe = i + run; probe < source.length;) {
        const tick = source.indexOf('`', probe);
        if (tick < 0) break;
        const length = runLength(source, tick);
        if (length === run) { close = tick; break; }
        probe = tick + length;
      }
      if (close < 0) {
        cell += source.slice(i, i + run);
        i += run - 1;
      } else {
        cell += source.slice(i, close + run).replace(/\\\|/g, '|');
        i = close + run - 1;
      }
    } else if (char === '\\' && source[i + 1] === '|') {
      cell += '|';
      i++;
    } else if (char === '\\' && source[i + 1] === '\\') {
      cell += '\\\\';
      i++;
    } else if (char === '|') {
      cells.push(cell.trim());
      cell = '';
    } else cell += char;
  }
  if (!cells.length) return null;
  if (source.startsWith('|')) cells.shift();
  if (!source.endsWith('|') || cell) cells.push(cell.trim());
  return cells;
}

function parseList(lines: string[], start: number, depth: number): { block: Block; next: number } {
  const first = listMarker(lines[start]);
  if (!first) return { block: { type: 'paragraph', content: parseInline(lines[start]) }, next: start + 1 };
  const base = first.indent;
  const items: ListItem[] = [];
  let index = start;
  while (index < lines.length) {
    let probe = index;
    while (probe < lines.length && !lines[probe].trim()) probe++;
    if (probe >= lines.length) break;
    const marker = listMarker(lines[probe]);
    if (!marker || marker.ordered !== first.ordered || Math.abs(marker.indent - base) > 1) break;
    index = probe + 1;

    const body: string[] = [];
    while (index < lines.length) {
      const line = lines[index];
      if (!line.trim()) {
        let next = index + 1;
        while (next < lines.length && !lines[next].trim()) next++;
        if (next >= lines.length || indentOf(lines[next]) < base + 2) break;
        for (; index < next; index++) body.push(lines[index]);
        continue;
      }
      const indent = indentOf(line);
      if (listMarker(line) && indent <= base + 1) break;
      if (indent <= base) break;
      body.push(line);
      index++;
    }

    const indents = body.filter((line) => line.trim()).map(indentOf);
    const cut = indents.length ? Math.min(...indents) : 0;
    const dedented = body.map((line) => line.slice(Math.min(cut, indentOf(line))));
    let plain = 0;
    while (plain < dedented.length && dedented[plain].trim() && !isBlockStart(dedented[plain])) plain++;
    const text = [marker.content, ...dedented.slice(0, plain).map((line) => line.trim())].join('\n');
    const rest = dedented.slice(plain);
    items.push({
      content: parseInline(text),
      blocks: rest.length === 0 ? [] : depth < MAX_BLOCK_DEPTH ? parseBlocks(rest, depth + 1)
        : [{ type: 'paragraph', content: parseInline(rest.map((line) => line.trim()).join('\n')) }],
    });
  }
  return { block: { type: 'list', ordered: first.ordered, start: first.number, items }, next: index };
}

function parseBlocks(lines: string[], depth: number): Block[] {
  const blocks: Block[] = [];
  let index = 0;
  while (index < lines.length) {
    const line = lines[index];
    if (!line.trim()) {
      index++;
      continue;
    }
    if (isFenceOpen(line)) {
      const [, marker, info] = fenceRe.exec(line)!;
      const body: string[] = [];
      index++;
      while (index < lines.length) {
        const close = closeFenceRe.exec(lines[index]);
        if (close && close[1][0] === marker[0] && close[1].length >= marker.length) break;
        body.push(lines[index]);
        index++;
      }
      index++;
      blocks.push({ type: 'code', text: body.join('\n'), lang: info.trim().split(/\s+/, 1)[0] });
      continue;
    }
    const heading = headingRe.exec(line);
    if (heading) {
      const content = heading[2].replace(/\s+#+\s*$/, '').trim();
      blocks.push({ type: 'heading', level: heading[1].length, content: parseInline(content) });
      index++;
      continue;
    }
    if (ruleRe.test(line)) {
      blocks.push({ type: 'rule' });
      index++;
      continue;
    }
    if (quoteRe.test(line)) {
      const inner: string[] = [];
      while (index < lines.length && quoteRe.test(lines[index])) {
        inner.push(lines[index].replace(/^ {0,3}> ?/, ''));
        index++;
      }
      blocks.push({
        type: 'quote',
        blocks: depth < MAX_BLOCK_DEPTH ? parseBlocks(inner, depth + 1)
          : [{ type: 'paragraph', content: parseInline(inner.join('\n')) }],
      });
      continue;
    }
    if (listMarker(line)) {
      const { block, next } = parseList(lines, index, depth);
      blocks.push(block);
      index = next;
      continue;
    }
    const divider = lines[index + 1] ?? '';
    if (line.includes('|') && tableDivider.test(divider)) {
      const headers = tableCells(line);
      const columns = tableCells(divider) ?? [divider.trim()];
      if (headers?.length && headers.length === columns.length) {
        const alignments = columns.map((cell) => cell.endsWith(':') ? cell.startsWith(':') ? 'center' : 'right' : 'left');
        const rows: Inline[][][] = [];
        index += 2;
        while (index < lines.length && !isBlockStart(lines[index])) {
          const cells = tableCells(lines[index]);
          if (!cells) break;
          rows.push(headers.map((_, col) => parseInline(cells[col] ?? '')));
          index++;
        }
        blocks.push({ type: 'table', headers: headers.map((cell) => parseInline(cell)), alignments, rows });
        continue;
      }
      // Um separador válido com quantidade errada de colunas ainda é texto da tentativa de tabela.
      if (headers?.length) {
        blocks.push({ type: 'paragraph', content: parseInline(`${line.trim()}\n${divider.trim()}`) });
        index += 2;
        continue;
      }
    }
    const paragraph = [line];
    index++;
    while (index < lines.length && lines[index].trim() && !isBlockStart(lines[index])
      && !(lines[index].includes('|') && tableDivider.test(lines[index + 1] ?? ''))) {
      paragraph.push(lines[index]);
      index++;
    }
    blocks.push({ type: 'paragraph', content: parseInline(paragraph.map((item) => item.trim()).join('\n')) });
  }
  return blocks;
}

export function parseMarkdown(text: string): Block[] {
  if (typeof text !== 'string' || !text) return [];
  try {
    return parseBlocks(text.replace(/\r\n?/g, '\n').replace(/\t/g, '    ').split('\n'), 0);
  } catch {
    return [{ type: 'paragraph', content: [{ type: 'text', text }] }];
  }
}

function renderInline(nodes: Inline[]): ReactNode[] {
  return nodes.map((node, index) => {
    switch (node.type) {
      case 'text': return <Fragment key={index}>{node.text}</Fragment>;
      case 'br': return <br key={index} />;
      case 'code': return <code key={index}>{node.text}</code>;
      case 'strong': return <strong key={index}>{renderInline(node.children)}</strong>;
      case 'em': return <em key={index}>{renderInline(node.children)}</em>;
      case 'link': return <a key={index} href={node.href} target="_blank" rel="noreferrer noopener">{renderInline(node.children)}</a>;
    }
  });
}

function renderBlocks(blocks: Block[], trailing?: ReactNode): ReactNode[] {
  return blocks.map((block, index) => renderBlock(block, index === blocks.length - 1 ? trailing : undefined, index));
}

function CodeBlock({ text, lang }: Extract<Block, { type: 'code' }>) {
  const [feedback, setFeedback] = useState('');
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setFeedback('Copiado!');
    } catch {
      setFeedback('Não foi possível copiar.');
    }
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setFeedback(''), 1800);
  }

  return <div className="md-code">
    <div className="md-code-bar"><span>{lang || 'código'}</span>
      <button className="btn-secondary" type="button" onClick={() => void copy()}>{feedback || 'Copiar'}</button>
    </div>
    <pre><code>{text}</code></pre>
  </div>;
}

function renderBlock(block: Block, trailing: ReactNode, key: number): ReactNode {
  switch (block.type) {
    case 'heading': {
      const Tag = block.level <= 2 ? 'h3' : 'h4';
      return <Tag key={key}>{renderInline(block.content)}{trailing}</Tag>;
    }
    case 'paragraph': return <p key={key}>{renderInline(block.content)}{trailing}</p>;
    case 'list': {
      const Tag = block.ordered ? 'ol' : 'ul';
      return (
        <Tag key={key} start={block.ordered && block.start !== 1 ? block.start : undefined}>
          {block.items.map((item, position) => {
            const last = position === block.items.length - 1;
            return (
              <li key={position}>
                {renderInline(item.content)}
                {last && item.blocks.length === 0 && trailing}
                {renderBlocks(item.blocks, last ? trailing : undefined)}
              </li>
            );
          })}
        </Tag>
      );
    }
    case 'quote': return <blockquote key={key}>{renderBlocks(block.blocks, trailing)}</blockquote>;
    case 'code': return <Fragment key={key}><CodeBlock {...block} />{trailing}</Fragment>;
    case 'table': return <Fragment key={key}>
      <div className="md-table-wrap" tabIndex={0} role="region" aria-label="Tabela da mensagem">
        <table>
          <thead><tr>{block.headers.map((cell, i) => <th key={i} scope="col" style={{ textAlign: block.alignments[i] }}>
            {renderInline(cell)}
          </th>)}</tr></thead>
          <tbody>{block.rows.map((row, i) => <tr key={i}>{row.map((cell, col) => <td key={col} style={{ textAlign: block.alignments[col] }}>
            {renderInline(cell)}
          </td>)}</tr>)}</tbody>
        </table>
      </div>{trailing}
    </Fragment>;
    case 'rule': return <Fragment key={key}><hr />{trailing}</Fragment>;
  }
}

/** `trailing` fica no fim do último trecho de texto (usado pelo cursor de mensagem em andamento). */
export const Markdown = memo(function Markdown({ text, trailing }: { text: string; trailing?: ReactNode }) {
  const blocks = useMemo(() => parseMarkdown(text), [text]);
  return <div className="md">{blocks.length ? renderBlocks(blocks, trailing) : trailing}</div>;
});
