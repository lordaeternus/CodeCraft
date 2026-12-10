import { describe, expect, it } from 'vitest';
import { pullRequestLinks, safeExternalHref } from './urls';

describe('safeExternalHref', () => {
  it.each([
    'https://exemplo.com/pagina?x=1#topo',
    'http://127.0.0.1:4317/',
    't3code://thread/abc',
    'vscode://file/C:/ProjetosExemplo/CodeCraft/src/main.tsx:10',
  ])('aceita %s', url => expect(safeExternalHref(url)).toBe(url));

  it.each([
    'javascript:alert(1)', 'JavaScript:alert(1)', 'data:text/html,<script>alert(1)</script>',
    'vbscript:msgbox(1)', 'file:///C:/Windows/win.ini', 'ftp://exemplo.com',
  ])('bloqueia o esquema de %s', url => expect(safeExternalHref(url)).toBeNull());

  it.each([
    ' https://exemplo.com', 'https://exemplo.com ', 'https://exe mplo.com',
    'java\tscript:alert(1)', 'java\nscript:alert(1)', 'https://exemplo.com/\u0000', 'https://exemplo.com/\u001f',
    'https://exemplo.com/\u007f', 'https://exemplo.com/\u2028',
  ])('bloqueia controle ou espaço em %j', url => expect(safeExternalHref(url)).toBeNull());

  it('bloqueia vazio, nulo, indefinido e texto que não é URL', () => {
    expect(safeExternalHref('')).toBeNull();
    expect(safeExternalHref(null)).toBeNull();
    expect(safeExternalHref(undefined)).toBeNull();
    expect(safeExternalHref('/caminho/relativo')).toBeNull();
    expect(safeExternalHref('exemplo.com')).toBeNull();
  });

  it('respeita a lista de esquemas informada', () => {
    expect(safeExternalHref('https://exemplo.com', ['http:'])).toBeNull();
    expect(safeExternalHref('mailto:oi@exemplo.com', ['mailto:'])).toBe('mailto:oi@exemplo.com');
    expect(safeExternalHref('vscode://file/x', ['https:'])).toBeNull();
  });
});

describe('pullRequestLinks', () => {
  it('só deixa no href links http/https limpos; caracteres de controle e outros esquemas somem (Quadro e conversa)', () => {
    const prs = [
      { url: 'https://github.com/o/r/pull/1', number: 1 },
      { url: 'https://github.com/o/r/pull/2' + String.fromCharCode(1), number: 2 },
      { url: 'https://github.com/o/r/pull/3' + String.fromCharCode(127), number: 3 },
      { url: 'javascript:alert(1)', number: 4 },
      { url: 'vscode://file/C:/x', number: 5 },
      { url: 'http://', number: 6 },
    ];
    expect(pullRequestLinks(prs)).toEqual([{ url: 'https://github.com/o/r/pull/1', number: 1, href: 'https://github.com/o/r/pull/1' }]);
  });
});
