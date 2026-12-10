import { describe, expect, it, vi } from 'vitest';
import type { RunGit } from './delivery';
import { countDirtyEntries, createRepoHealthCache, inspectRepoHealth, parseAheadBehind, parseGithubRepo } from './repoHealth';

const ok = (stdout = '') => ({ code: 0, stdout, stderr: '' });
const fail = (code = 128) => ({ code, stdout: '', stderr: 'fatal' });
const now = () => new Date('2026-12-06T12:00:00Z');

interface Scenario {
  head?: ReturnType<typeof ok>;
  status?: ReturnType<typeof ok>;
  upstream?: ReturnType<typeof ok>;
  remote?: ReturnType<typeof ok>;
}

/** Dublê do git: responde pelo primeiro argumento do comando, sem tocar em nenhum repositório real. */
function fakeGit({ head = ok('main\n'), status = ok(''), upstream = fail(), remote = fail() }: Scenario = {}) {
  return vi.fn<RunGit>(async (_cwd, args) => {
    switch (args[0]) {
      case 'rev-parse': return head;
      case 'status': return status;
      case 'rev-list': return upstream;
      case 'remote': return remote;
      default: throw new Error(`comando inesperado: ${args.join(' ')}`);
    }
  });
}

describe('inspectRepoHealth', () => {
  it('repositório limpo, sem upstream nem remote', async () => {
    const runGit = fakeGit();
    expect(await inspectRepoHealth('p1', '/tmp/projeto', runGit, now)).toEqual({
      projectId: 'p1', isGit: true, branch: 'main', detached: false, dirtyCount: 0, ahead: 0, behind: 0,
      githubRepo: null, checkedAt: '2026-12-06T12:00:00.000Z',
    });
    expect(runGit).toHaveBeenCalledWith('/tmp/projeto', ['rev-parse', '--abbrev-ref', 'HEAD']);
    expect(runGit).toHaveBeenCalledWith('/tmp/projeto', ['status', '--porcelain', '-z', '-uall']);
    expect(runGit).toHaveBeenCalledWith('/tmp/projeto', ['rev-list', '--left-right', '--count', '@{u}...HEAD']);
    expect(runGit).toHaveBeenCalledWith('/tmp/projeto', ['remote', 'get-url', 'origin']);
  });

  it('conta alterações locais, inclusive arquivos não rastreados e renomeações', async () => {
    const status = ok(' M src/a.ts\0?? novo.ts\0?? pasta/outro.ts\0R  novo-nome.ts\0nome-antigo.ts\0');
    expect(await inspectRepoHealth('p1', '/x', fakeGit({ status }), now)).toMatchObject({ isGit: true, dirtyCount: 4 });
  });

  it('HEAD solto: sem branch e marcado como detached', async () => {
    expect(await inspectRepoHealth('p1', '/x', fakeGit({ head: ok('HEAD\n') }), now))
      .toMatchObject({ isGit: true, branch: null, detached: true });
  });

  it('ahead/behind vem de "@{u}...HEAD" (esquerda = behind, direita = ahead)', async () => {
    expect(await inspectRepoHealth('p1', '/x', fakeGit({ upstream: ok('3\t2\n') }), now))
      .toMatchObject({ ahead: 2, behind: 3 });
  });

  it('upstream ausente não é erro', async () => {
    expect(await inspectRepoHealth('p1', '/x', fakeGit({ upstream: fail(128) }), now))
      .toMatchObject({ isGit: true, ahead: 0, behind: 0 });
  });

  it.each([
    ['https://github.com/example-org/codecraft.git\n', 'example-org/codecraft'],
    ['https://github.com/owner/repo\n', 'owner/repo'],
    ['git@github.com:owner/repo.git\n', 'owner/repo'],
    ['https://gitlab.com/owner/repo.git\n', null],
  ])('remote %s → %s', async (remote, githubRepo) => {
    expect((await inspectRepoHealth('p1', '/x', fakeGit({ remote: ok(remote) }), now)).githubRepo).toBe(githubRepo);
  });

  it('diretório fora de um repositório Git vira isGit:false, sem lançar', async () => {
    const runGit = fakeGit({ head: fail(128), status: fail(128), upstream: fail(128), remote: fail(128) });
    expect(await inspectRepoHealth('p1', '/tmp/nao-e-git', runGit, now)).toEqual({
      projectId: 'p1', isGit: false, branch: null, detached: false, dirtyCount: 0, ahead: 0, behind: 0,
      githubRepo: null, checkedAt: '2026-12-06T12:00:00.000Z',
    });
  });

  it('repositório sem commits ainda é Git (só o rev-parse falha)', async () => {
    expect(await inspectRepoHealth('p1', '/x', fakeGit({ head: fail(128), status: ok('?? a.txt\0') }), now))
      .toMatchObject({ isGit: true, branch: null, detached: false, dirtyCount: 1 });
  });

  it('o git falhar ao iniciar (rejeição) também vira não-Git', async () => {
    const runGit = vi.fn<RunGit>().mockRejectedValue(new Error('spawn git ENOENT'));
    expect(await inspectRepoHealth('p1', '/x', runGit, now)).toMatchObject({ isGit: false });
  });
});

describe('parsers', () => {
  it('parseGithubRepo aceita HTTPS, SSH e ssh://, e descarta credenciais', () => {
    expect(parseGithubRepo('https://github.com/a-b/c.d.git')).toBe('a-b/c.d');
    expect(parseGithubRepo('https://usuario:segredo@github.com/owner/repo.git')).toBe('owner/repo');
    expect(parseGithubRepo('ssh://git@github.com/owner/repo.git')).toBe('owner/repo');
    expect(parseGithubRepo('git@github.com:owner/repo')).toBe('owner/repo');
    expect(parseGithubRepo('https://github.com.falso.com/owner/repo')).toBeNull();
    expect(parseGithubRepo('')).toBeNull();
  });

  it('countDirtyEntries ignora entradas vazias', () => {
    expect(countDirtyEntries('')).toBe(0);
    expect(countDirtyEntries('?? a\0')).toBe(1);
  });

  it('parseAheadBehind devolve zeros para saída inesperada', () => {
    expect(parseAheadBehind('0\t0\n')).toEqual({ ahead: 0, behind: 0 });
    expect(parseAheadBehind('lixo')).toEqual({ ahead: 0, behind: 0 });
  });
});

describe('createRepoHealthCache', () => {
  const target = (id: string) => ({ id, path: `/tmp/${id}` });
  const calls = (runGit: ReturnType<typeof fakeGit>, id: string) =>
    runGit.mock.calls.filter(([cwd, args]) => cwd === `/tmp/${id}` && args[0] === 'status').length;

  it('reaproveita o resultado dentro do TTL e consulta de novo depois dele', async () => {
    let clock = 1_000;
    const runGit = fakeGit();
    const cache = createRepoHealthCache({ runGit, ttlMs: 10_000, now: () => clock });
    const first = await cache.getMany([target('a')]);
    clock += 9_999;
    expect(await cache.getMany([target('a')])).toEqual(first);
    expect(calls(runGit, 'a')).toBe(1);
    clock += 1;
    await cache.getMany([target('a')]);
    expect(calls(runGit, 'a')).toBe(2);
  });

  it('consultas simultâneas do mesmo projeto compartilham uma só execução', async () => {
    const runGit = fakeGit();
    const cache = createRepoHealthCache({ runGit });
    await Promise.all([cache.getMany([target('a')]), cache.getMany([target('a')]), cache.getMany([target('a')])]);
    expect(calls(runGit, 'a')).toBe(1);
  });

  it('refaz a consulta quando o caminho do projeto muda', async () => {
    const runGit = fakeGit();
    const cache = createRepoHealthCache({ runGit });
    await cache.getMany([{ id: 'a', path: '/tmp/antes' }]);
    await cache.getMany([{ id: 'a', path: '/tmp/depois' }]);
    expect(runGit.mock.calls.filter(([, args]) => args[0] === 'status').map(([cwd]) => cwd)).toEqual(['/tmp/antes', '/tmp/depois']);
  });

  it('inspeciona no máximo 4 projetos ao mesmo tempo', async () => {
    let active = 0;
    let peak = 0;
    const gates: (() => void)[] = [];
    const runGit = vi.fn<RunGit>(async (_cwd, args) => {
      if (args[0] !== 'rev-parse') return fail();
      active++;
      peak = Math.max(peak, active);
      await new Promise<void>(resolve => gates.push(resolve));
      active--;
      return ok('main\n');
    });
    const cache = createRepoHealthCache({ runGit });
    const ids = ['a', 'b', 'c', 'd', 'e', 'f'];
    let done = false;
    const result = cache.getMany(ids.map(target)).finally(() => { done = true; });
    await vi.waitFor(() => expect(gates).toHaveLength(4));
    expect(peak).toBe(4);
    while (!done) {
      gates.splice(0).forEach(release => release());
      await new Promise(resolve => setImmediate(resolve));
    }
    expect(Object.keys(await result).sort()).toEqual(ids);
    expect(peak).toBe(4);
  });

  it('a vaga liberada passa direto para quem espera, sem furar o limite com uma chamada que chega no mesmo instante', async () => {
    let active = 0;
    let peak = 0;
    const gates: (() => void)[] = [];
    const runGit = vi.fn<RunGit>(async (_cwd, args) => {
      if (args[0] !== 'rev-parse') return fail();
      active++;
      peak = Math.max(peak, active);
      await new Promise<void>(resolve => gates.push(resolve));
      active--;
      return ok('main\n');
    });
    let late: Promise<unknown> | null = null;
    let calls = 0;
    // A 2ª leitura do relógio é o cache.set de 'a', logo antes do release: o 'c' chega na fila de microtarefas
    // antes do acordar de 'b' — exatamente a janela em que um contador ingênuo deixaria dois rodando.
    const now = () => {
      if (++calls === 2) queueMicrotask(() => { late = cache.getMany([target('c')]); });
      return 0;
    };
    const cache = createRepoHealthCache({ runGit, maxConcurrent: 1, now });
    let settled = false;
    const first = cache.getMany([target('a'), target('b')]).finally(() => { settled = true; });
    while (!settled || late === null) {
      await new Promise(resolve => setImmediate(resolve));
      gates.splice(0, 1).forEach(release => release());
    }
    await first;
    while (gates.length || active) {
      gates.splice(0).forEach(release => release());
      await new Promise(resolve => setImmediate(resolve));
    }
    await late;
    expect(peak).toBe(1);
  });

  it('projetos que saem da lista saem do cache', async () => {
    const runGit = fakeGit();
    const cache = createRepoHealthCache({ runGit });
    await cache.getMany([target('a'), target('b')]);
    await cache.getMany([target('b')]);
    await cache.getMany([target('a')]);
    expect(calls(runGit, 'a')).toBe(2);
    expect(calls(runGit, 'b')).toBe(1);
  });
});
