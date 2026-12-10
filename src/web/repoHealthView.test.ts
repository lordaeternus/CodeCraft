import { describe, expect, it } from 'vitest';
import type { RepoHealthView } from '../shared/types';
import { repoSummary, repoTagSegments, sameRepoHealth, truncationLabel, vscodeFolderHref } from './repoHealthView';

const health = (patch: Partial<RepoHealthView> = {}): RepoHealthView => ({
  projectId: 'p', isGit: true, branch: 'main', detached: false, dirtyCount: 0, ahead: 0, behind: 0, githubRepo: null,
  checkedAt: '2026-12-06T12:00:00Z', ...patch,
});

describe('etiqueta do prédio', () => {
  it('limpo: só o branch', () => {
    expect(repoTagSegments(health())).toEqual([{ text: '⎇ main', tone: 'branch' }]);
  });

  it('alterações locais ganham a bolinha âmbar com a contagem', () => {
    expect(repoTagSegments(health({ dirtyCount: 3 }))).toEqual([
      { text: '⎇ main', tone: 'branch' }, { text: '•3', tone: 'dirty' },
    ]);
  });

  it('o processo rodando só aparece quando informado', () => {
    expect(repoTagSegments(health()).some(({ tone }) => tone === 'running')).toBe(false);
    expect(repoTagSegments(health(), { processRunning: true }).at(-1)).toEqual({ text: '▶', tone: 'running' });
  });

  it('o ▶ vem depois do ramo e das alterações locais', () => {
    expect(repoTagSegments(health({ dirtyCount: 2 }), { processRunning: true })).toEqual([
      { text: '⎇ main', tone: 'branch' }, { text: '•2', tone: 'dirty' }, { text: '▶', tone: 'running' },
    ]);
    expect(repoTagSegments(health(), { processRunning: false })).toEqual([{ text: '⎇ main', tone: 'branch' }]);
  });

  it('script rodando numa pasta fora do Git (ou sem raio-X ainda) mostra só o ▶', () => {
    expect(repoTagSegments(undefined, { processRunning: true })).toEqual([{ text: '▶', tone: 'running' }]);
    expect(repoTagSegments(health({ isGit: false, branch: null }), { processRunning: true })).toEqual([{ text: '▶', tone: 'running' }]);
  });

  it('sem raio-X ou fora do Git não há etiqueta', () => {
    expect(repoTagSegments(undefined)).toEqual([]);
    expect(repoTagSegments(health({ isGit: false, branch: null }))).toEqual([]);
  });

  it('HEAD solto, repositório sem commits e branch muito longo', () => {
    expect(repoTagSegments(health({ branch: null, detached: true }))[0].text).toBe('⎇ HEAD solto');
    expect(repoTagSegments(health({ branch: null }))[0].text).toBe('⎇ sem commits');
    const long = repoTagSegments(health({ branch: 'feat/uma-funcionalidade-com-nome-gigante' }))[0].text;
    expect([...long]).toHaveLength(2 + 22);
    expect(long.endsWith('…')).toBe(true);
  });
});

describe('barra de Raio-X', () => {
  it('limpo e em dia', () => {
    expect(repoSummary(health())).toEqual({ branch: '⎇ main', status: 'limpo', dirty: false, sync: '' });
  });

  it('alterações locais no singular e no plural, com ↑ahead ↓behind só quando maiores que zero', () => {
    expect(repoSummary(health({ dirtyCount: 1 }))).toMatchObject({ status: '1 alteração local', dirty: true });
    expect(repoSummary(health({ dirtyCount: 5, ahead: 2 }))).toMatchObject({ status: '5 alterações locais', sync: '↑2' });
    expect(repoSummary(health({ behind: 3 }))?.sync).toBe('↓3');
    expect(repoSummary(health({ ahead: 2, behind: 3 }))?.sync).toBe('↑2 ↓3');
  });

  it('pasta fora do Git não tem resumo', () => {
    expect(repoSummary(health({ isGit: false }))).toBeNull();
  });
});

describe('contagem das missões', () => {
  it('mostra "Mostrando 24 de N" só quando a lista foi cortada', () => {
    expect(truncationLabel(24, 31)).toBe('Mostrando 24 de 31 missões abertas.');
    expect(truncationLabel(24, 24)).toBeNull();
    expect(truncationLabel(5, 3)).toBeNull();
  });
});

describe('link do VS Code', () => {
  it('caminho do Windows vira vscode://file/C:/...', () => {
    expect(vscodeFolderHref('C:\\ProjetosExemplo\\CodeCraft')).toBe('vscode://file/C:/ProjetosExemplo/CodeCraft');
  });

  it('codifica espaços, acentos, "?" e "#"', () => {
    expect(vscodeFolderHref('C:\\Meus ProjetosExemplo\\Ação #1?')).toBe('vscode://file/C:/Meus%20ProjetosExemplo/A%C3%A7%C3%A3o%20%231%3F');
  });

  it('caminho POSIX não duplica a barra e caminho vazio não gera link', () => {
    expect(vscodeFolderHref('/home/example/app')).toBe('vscode://file/home/example/app');
    expect(vscodeFolderHref('  ')).toBeNull();
  });
});

describe('comparação do raio-X', () => {
  it('ignora só o horário da checagem', () => {
    const a = { p: health() };
    expect(sameRepoHealth(a, { p: health({ checkedAt: '2026-12-06T12:00:20Z' }) })).toBe(true);
    expect(sameRepoHealth(a, { p: health({ dirtyCount: 1 }) })).toBe(false);
    expect(sameRepoHealth(a, { q: health() })).toBe(false);
    expect(sameRepoHealth(a, {})).toBe(false);
  });
});
