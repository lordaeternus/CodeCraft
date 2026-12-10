import { describe, expect, it, vi } from 'vitest';
import type { RunGit } from './delivery';
import {
  briefError, createGithubCache, createGithubPr, fetchGithubProject, spawnCapture, summarizeChecks, validatePrFields, type CreateGithubPrOptions, type GhResult, type RunGh,
} from './github';

const gh = (stdout = '', code = 0, stderr = ''): GhResult => ({ code, stdout, stderr });
const git = (stdout = '', code = 0, stderr = '') => ({ code, stdout, stderr });

describe('summarizeChecks', () => {
  it('sem checks → nenhum', () => {
    for (const rollup of [[], undefined, null, 'x', {}]) expect(summarizeChecks(rollup)).toEqual({ ci: 'nenhum', ciSummary: 'Sem checks' });
  });

  it('todos com sucesso (CheckRun e StatusContext misturados) → verde', () => {
    expect(summarizeChecks([
      { __typename: 'CheckRun', status: 'COMPLETED', conclusion: 'SUCCESS' },
      { __typename: 'CheckRun', status: 'COMPLETED', conclusion: 'NEUTRAL' },
      { __typename: 'CheckRun', status: 'COMPLETED', conclusion: 'SKIPPED' },
      { __typename: 'StatusContext', state: 'SUCCESS' },
    ])).toEqual({ ci: 'verde', ciSummary: '4/4 checks passaram' });
  });

  it('qualquer falha → vermelho, com singular e plural', () => {
    expect(summarizeChecks([{ status: 'COMPLETED', conclusion: 'FAILURE' }, { status: 'COMPLETED', conclusion: 'SUCCESS' }, { status: 'IN_PROGRESS' }]))
      .toEqual({ ci: 'vermelho', ciSummary: '1 check falhou' });
    expect(summarizeChecks([{ state: 'ERROR' }, { status: 'COMPLETED', conclusion: 'TIMED_OUT' }]))
      .toEqual({ ci: 'vermelho', ciSummary: '2 checks falharam' });
    for (const conclusion of ['CANCELLED', 'ACTION_REQUIRED', 'STARTUP_FAILURE', 'failure']) {
      expect(summarizeChecks([{ status: 'COMPLETED', conclusion }]).ci).toBe('vermelho');
    }
  });

  it('sem falha e com algo pendente → amarelo', () => {
    expect(summarizeChecks([{ status: 'IN_PROGRESS', conclusion: '' }, { status: 'QUEUED' }, { status: 'COMPLETED', conclusion: 'SUCCESS' }]))
      .toEqual({ ci: 'amarelo', ciSummary: '2 rodando' });
    expect(summarizeChecks([{ state: 'PENDING' }, { state: 'EXPECTED' }]).ci).toBe('amarelo');
    expect(summarizeChecks([{ status: 'WAITING' }]).ci).toBe('amarelo');
    expect(summarizeChecks([{ status: 'COMPLETED', conclusion: 'SUCCESS' }, { state: 'PENDING' }])).toMatchObject({ ci: 'amarelo', ciSummary: '1 rodando' });
  });

  it('valores desconhecidos nunca viram verde', () => {
    for (const rollup of [
      [{ status: 'COMPLETED', conclusion: 'MISTERIO' }], [{ status: 'COMPLETED' }], [{ state: 'NOVO_ESTADO' }], [{}], ['x'], [null],
      [{ status: 'COMPLETED', conclusion: 'SUCCESS' }, { state: 'ALGO' }],
    ]) expect(summarizeChecks(rollup).ci, JSON.stringify(rollup)).toBe('amarelo');
    expect(summarizeChecks([{ status: 'COMPLETED', conclusion: 'SUCCESS' }, { state: 'ALGO' }]).ciSummary).toBe('1 com estado desconhecido');
    // CheckRun ainda não concluído, mesmo com status fora da lista conhecida, não é verde nem finalizado.
    expect(summarizeChecks([{ status: 'ESTRANHO', conclusion: 'SUCCESS' }]).ci).toBe('amarelo');
  });

  it('falha pesa mais que pendência', () => {
    expect(summarizeChecks([{ state: 'PENDING' }, { state: 'FAILURE' }]).ci).toBe('vermelho');
  });
});

const pr = (extra: object = {}) => ({
  number: 7, title: 'Melhora a entrega', state: 'OPEN', headRefName: 'feat/entrega', url: 'https://github.com/o/r/pull/7',
  isDraft: false, reviewDecision: 'APPROVED', statusCheckRollup: [{ status: 'COMPLETED', conclusion: 'SUCCESS' }], updatedAt: '2026-12-01T10:00:00Z', ...extra,
});
const issue = (extra: object = {}) => ({
  number: 3, title: 'Bug no mapa', state: 'OPEN', labels: [{ name: 'bug', color: 'f00' }, { name: 'ui' }], url: 'https://github.com/o/r/issues/3',
  body: 'Linha um\n\n\nLinha   dois', updatedAt: '2026-12-02T10:00:00Z', ...extra,
});

/** Dublê do gh: responde por subcomando. */
function fakeGh(answers: { repo?: GhResult; pr?: GhResult; issue?: GhResult } = {}) {
  const run = vi.fn<RunGh>(async (_cwd, args) => {
    if (args[0] === 'repo') return answers.repo ?? gh(JSON.stringify({ nameWithOwner: 'o/r' }));
    if (args[0] === 'pr') return answers.pr ?? gh(JSON.stringify([pr()]));
    return answers.issue ?? gh(JSON.stringify([issue()]));
  });
  return run;
}

describe('fetchGithubProject', () => {
  const now = () => new Date('2026-12-06T12:00:00Z');

  it('lê PRs e issues em paralelo e usa os comandos verificados do gh', async () => {
    const run = fakeGh();
    const snapshot = await fetchGithubProject('/proj', run, now);
    expect(snapshot).toEqual({
      available: true, repo: 'o/r', fetchedAt: '2026-12-06T12:00:00.000Z',
      prs: [{ number: 7, title: 'Melhora a entrega', state: 'OPEN', branch: 'feat/entrega', url: 'https://github.com/o/r/pull/7', isDraft: false,
        reviewDecision: 'APPROVED', ci: 'verde', ciSummary: '1/1 checks passaram', updatedAt: '2026-12-01T10:00:00Z' }],
      issues: [{ number: 3, title: 'Bug no mapa', url: 'https://github.com/o/r/issues/3', labels: ['bug', 'ui'], bodyPreview: 'Linha um Linha dois', updatedAt: '2026-12-02T10:00:00Z' }],
    });
    const calls = run.mock.calls.map(([cwd, args]) => [cwd, args.join(' ')]);
    expect(calls).toContainEqual(['/proj', 'pr list --state open --limit 15 --json number,title,state,headRefName,url,isDraft,reviewDecision,statusCheckRollup,updatedAt']);
    expect(calls).toContainEqual(['/proj', 'issue list --state open --limit 20 --json number,title,state,labels,url,body,updatedAt']);
    expect(calls).toContainEqual(['/proj', 'repo view --json nameWithOwner']);
  });

  it('parse defensivo: campos ausentes ou de tipo errado não derrubam', async () => {
    const run = fakeGh({
      pr: gh(JSON.stringify([{ number: 1 }, { title: 'sem número' }, null, 'x', 5, { number: 2, title: 9, url: 'javascript:alert(1)', isDraft: 'sim', statusCheckRollup: 'x' }])),
      issue: gh(JSON.stringify([{ number: 4, labels: 'nada', body: 123 }, { number: 5, labels: [null, 'solta', { name: 7 }, { name: 'ok' }] }, { oops: true }])),
    });
    const snapshot = await fetchGithubProject('/proj', run, now);
    expect(snapshot.available).toBe(true);
    expect(snapshot.prs).toEqual([
      { number: 1, title: '(sem título)', state: 'OPEN', branch: '', url: '', isDraft: false, reviewDecision: '', ci: 'nenhum', ciSummary: 'Sem checks', updatedAt: '' },
      { number: 2, title: '(sem título)', state: 'OPEN', branch: '', url: '', isDraft: false, reviewDecision: '', ci: 'nenhum', ciSummary: 'Sem checks', updatedAt: '' },
    ]);
    expect(snapshot.issues).toEqual([
      { number: 4, title: '(sem título)', url: '', labels: [], bodyPreview: '', updatedAt: '' },
      { number: 5, title: '(sem título)', url: '', labels: ['solta', 'ok'], bodyPreview: '', updatedAt: '' },
    ]);
  });

  it('bodyPreview junta quebras e corta em ~280 caracteres', async () => {
    const snapshot = await fetchGithubProject('/proj', fakeGh({ issue: gh(JSON.stringify([issue({ body: `${'palavra '.repeat(100)}\n\nfim` })])) }), now);
    const { bodyPreview } = snapshot.issues[0];
    expect(bodyPreview.length).toBeLessThanOrEqual(280);
    expect(bodyPreview.endsWith('…')).toBe(true);
    expect(bodyPreview).not.toMatch(/\n/);
  });

  it('gh inexistente (ENOENT) → indisponível, com motivo calmo e sem lançar', async () => {
    const run = vi.fn<RunGh>(async () => ({ code: 1, stdout: '', stderr: 'spawn gh ENOENT', missing: true }));
    const snapshot = await fetchGithubProject('/proj', run, now);
    expect(snapshot).toMatchObject({ available: false, repo: null, prs: [], issues: [], fetchedAt: '2026-12-06T12:00:00.000Z' });
    expect(snapshot.reason).toMatch(/opcional.*gh auth login/);
  });

  it('não autenticado → indisponível com o passo para ativar', async () => {
    const run = fakeGh({ repo: gh('', 4, 'To get started with GitHub CLI, please run:  gh auth login'), pr: gh('', 4, 'gh auth login'), issue: gh('', 4, 'gh auth login') });
    const snapshot = await fetchGithubProject('/proj', run, now);
    expect(snapshot).toMatchObject({ available: false, repo: null, prs: [], issues: [] });
    expect(snapshot.reason).toMatch(/não está autenticado.*opcional.*gh auth login/);
  });

  it('sem remote do GitHub → indisponível', async () => {
    const failure = gh('', 1, 'none of the git remotes configured for this repository point to a known GitHub host');
    const snapshot = await fetchGithubProject('/proj', fakeGh({ repo: failure, pr: failure, issue: failure }), now);
    expect(snapshot).toMatchObject({ available: false, repo: null });
    expect(snapshot.reason).toMatch(/remote do GitHub.*opcional/);
  });

  it('JSON inválido, resposta de tipo errado ou exceção do executor → indisponível, sem lançar', async () => {
    expect((await fetchGithubProject('/proj', fakeGh({ pr: gh('isto não é json') }), now)).available).toBe(false);
    expect((await fetchGithubProject('/proj', fakeGh({ pr: gh('{"a":1}') }), now)).available).toBe(false);
    expect((await fetchGithubProject('/proj', fakeGh({ issue: gh('<html>') }), now)).available).toBe(false);
    expect((await fetchGithubProject('/proj', fakeGh({ repo: gh('[]') }), now)).available).toBe(false);
    const boom = vi.fn<RunGh>(async () => { throw new Error('quebrou'); });
    expect(await fetchGithubProject('/proj', boom, now)).toMatchObject({ available: false, repo: null, prs: [], issues: [] });
  });

  it('tempo esgotado e erro genérico têm motivos próprios', async () => {
    const timeout = vi.fn<RunGh>(async () => ({ code: 1, stdout: '', stderr: '', timedOut: true }));
    expect((await fetchGithubProject('/proj', timeout, now)).reason).toMatch(/demorou/);
    const generic = fakeGh({ pr: gh('', 1, 'HTTP 500') });
    expect((await fetchGithubProject('/proj', generic, now)).reason).toMatch(/opcional/);
  });

  it('repositório com Issues desligadas ainda mostra os PRs', async () => {
    const snapshot = await fetchGithubProject('/proj', fakeGh({ issue: gh('', 1, "the 'o/r' repository has disabled issues") }), now);
    expect(snapshot).toMatchObject({ available: true, issues: [] });
    expect(snapshot.prs).toHaveLength(1);
  });
});

describe('createGithubCache', () => {
  const target = { id: 'p1', path: '/proj' };

  it('reusa por 30 s, refaz depois e o refresh ignora o cache', async () => {
    let clock = 1_000_000;
    const run = fakeGh();
    const cache = createGithubCache({ runGh: run, now: () => clock });
    const first = await cache.get(target);
    expect(await cache.get(target)).toBe(first);
    expect(run).toHaveBeenCalledTimes(3);
    clock += 29_999;
    expect(await cache.get(target)).toBe(first);
    expect(run).toHaveBeenCalledTimes(3);
    await cache.get(target, true);
    expect(run).toHaveBeenCalledTimes(6);
    clock += 30_000;
    await cache.get(target);
    expect(run).toHaveBeenCalledTimes(9);
  });

  it('deduplica consultas em voo e separa por projeto e pasta', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>(resolve => { release = resolve; });
    const run = vi.fn<RunGh>(async (_cwd, args) => { await gate; return args[0] === 'repo' ? gh('{"nameWithOwner":"o/r"}') : gh('[]'); });
    const cache = createGithubCache({ runGh: run });
    const [a, b] = [cache.get(target), cache.get(target)];
    release();
    expect(await a).toBe(await b);
    expect(run).toHaveBeenCalledTimes(3);
    await cache.get({ id: 'p2', path: '/outro' });
    expect(run).toHaveBeenCalledTimes(6);
    await cache.get({ id: 'p1', path: '/proj-movido' });
    expect(run).toHaveBeenCalledTimes(9);
  });

  it('invalidate descarta o cache e uma consulta em voo não o repovoa', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>(resolve => { release = resolve; });
    let slow = true;
    const run = vi.fn<RunGh>(async (_cwd, args) => {
      if (slow) await gate;
      return args[0] === 'repo' ? gh('{"nameWithOwner":"o/r"}') : gh('[]');
    });
    const cache = createGithubCache({ runGh: run });
    const stale = cache.get(target);
    cache.invalidate(target.id);
    slow = false;
    release();
    await stale;
    const callsBefore = run.mock.calls.length;
    await cache.get(target);
    expect(run.mock.calls.length).toBe(callsBefore + 3);
  });
});

describe('validatePrFields', () => {
  it('aceita e normaliza', () => {
    expect(validatePrFields({ title: '  Título  ', body: 'Corpo\ncom linhas', draft: true })).toEqual({ ok: true, title: 'Título', body: 'Corpo\ncom linhas', draft: true });
    expect(validatePrFields({ title: 'x' })).toEqual({ ok: true, title: 'x', body: '', draft: false });
    expect(validatePrFields({ title: 'x'.repeat(120), body: 'y'.repeat(20_000) }).ok).toBe(true);
  });

  it.each([
    [{ title: '' }], [{ title: '   ' }], [{ title: 'x'.repeat(121) }], [{ title: '-flag' }], [{ title: 'a\nb' }], [{ title: 'a\u0000b' }],
    [{ title: 7 }], [{ title: undefined }], [{ title: 'ok', body: 7 }], [{ title: 'ok', body: 'x'.repeat(20_001) }], [{ title: 'ok', body: 'a\0b' }],
    [{ title: 'ok', draft: 'sim' }], [{ title: 'ok', draft: null }],
  ])('recusa %j', input => {
    expect(validatePrFields(input)).toMatchObject({ ok: false, error: expect.any(String) });
  });
});

describe('createGithubPr', () => {
  const projectPath = 'C:\\proj\\principal';
  const worktreePath = 'C:\\proj\\ramo';
  const branch = 'feat/entrega';

  function setup(overrides: Partial<CreateGithubPrOptions> = {}, gitAnswers: Partial<Record<'rev-parse' | 'status' | 'push', ReturnType<typeof git>>> = {}, ghAnswer?: GhResult) {
    const order: string[] = [];
    const runGit = vi.fn<RunGit>(async (_cwd, args, input) => {
      order.push(`git ${args.join(' ')}`);
      expect(input).toBeUndefined();
      if (args[0] === 'rev-parse') return gitAnswers['rev-parse'] ?? git(`${branch}\n`);
      if (args[0] === 'status') return gitAnswers.status ?? git('');
      if (args[0] === 'push') return gitAnswers.push ?? git('', 0, 'Branch set up to track');
      return git('', 1);
    });
    const stdins: (string | undefined)[] = [];
    const runGh = vi.fn<RunGh>(async (_cwd, args, stdin) => {
      order.push(`gh ${args.join(' ')}`);
      stdins.push(stdin);
      return ghAnswer ?? gh('Creating pull request for feat/entrega into main\nhttps://github.com/o/r/pull/12\n');
    });
    const options: CreateGithubPrOptions = {
      projectPath, worktreePath, branch, targetBranch: 'main', title: 'Minha entrega', body: 'Resumo da IA\n- a.ts', draft: false, runGit, runGh, ...overrides,
    };
    return { options, order, runGit, runGh, stdins };
  }

  it('faz git push e depois gh pr create com o corpo pelo stdin', async () => {
    const onCreated = vi.fn();
    const { options, order, runGit, runGh, stdins } = setup({ onCreated });
    expect(await createGithubPr(options)).toEqual({ ok: true, url: 'https://github.com/o/r/pull/12' });
    expect(order).toEqual([
      'git rev-parse --abbrev-ref HEAD', 'git status --porcelain', `git push -u origin ${branch}`,
      `gh pr create --head ${branch} --base main --title Minha entrega --body-file -`,
    ]);
    expect(runGit.mock.calls.every(([cwd]) => cwd === worktreePath)).toBe(true);
    expect(runGh).toHaveBeenCalledExactlyOnceWith(worktreePath, expect.any(Array), 'Resumo da IA\n- a.ts');
    expect(stdins).toEqual(['Resumo da IA\n- a.ts']);
    expect(onCreated).toHaveBeenCalledOnce();
  });

  it('o corpo nunca aparece nos argumentos', async () => {
    const { options, runGh } = setup({ body: '--title injetado\n$(rm -rf /)' });
    await createGithubPr(options);
    expect(runGh.mock.calls[0][1].join(' ')).not.toContain('injetado');
    expect(runGh.mock.calls[0][2]).toBe('--title injetado\n$(rm -rf /)');
  });

  it('adiciona --draft quando pedido', async () => {
    const { options, runGh } = setup({ draft: true });
    await createGithubPr(options);
    expect(runGh.mock.calls[0][1]).toEqual(['pr', 'create', '--head', branch, '--base', 'main', '--title', 'Minha entrega', '--body-file', '-', '--draft']);
  });

  it('push falho → erro claro e o gh não é chamado', async () => {
    const onCreated = vi.fn();
    const { options, runGh } = setup({ onCreated }, { push: git('', 1, "fatal: unable to access 'https://user:segredo@github.com/o/r.git/': Could not resolve host") });
    const result = await createGithubPr(options);
    expect(result).toMatchObject({ ok: false, error: expect.stringContaining('git push') });
    expect(JSON.stringify(result)).not.toContain('segredo');
    expect(runGh).not.toHaveBeenCalled();
    expect(onCreated).not.toHaveBeenCalled();
  });

  it('push que lança exceção também não chama o gh', async () => {
    const { options, runGh } = setup();
    options.runGit = vi.fn<RunGit>(async (_cwd, args) => { if (args[0] === 'push') throw new Error('x'); return args[0] === 'rev-parse' ? git(`${branch}\n`) : git(''); });
    expect(await createGithubPr(options)).toMatchObject({ ok: false });
    expect(runGh).not.toHaveBeenCalled();
  });

  it.each([
    ['vazio', ''], ['só espaços', '   '], ['maior que 120', 'x'.repeat(121)], ['começa com -', '--web'], ['quebra de linha', 'linha1\nlinha2'],
  ])('título inválido (%s) é recusado antes de qualquer processo', async (_name, title) => {
    const { options, runGit, runGh } = setup({ title });
    expect(await createGithubPr(options)).toMatchObject({ ok: false, error: expect.stringContaining('título') });
    expect(runGit).not.toHaveBeenCalled();
    expect(runGh).not.toHaveBeenCalled();
  });

  it('corpo grande demais e rascunho inválido são recusados antes de qualquer processo', async () => {
    const { options, runGit } = setup({ body: 'x'.repeat(20_001) });
    expect((await createGithubPr(options)).ok).toBe(false);
    expect((await createGithubPr({ ...options, body: 'ok', draft: 'sim' as unknown as boolean })).ok).toBe(false);
    expect(runGit).not.toHaveBeenCalled();
  });

  it('worktree sujo → recusa sem push', async () => {
    const { options, order, runGh } = setup({}, { status: git(' M src/a.ts\n') });
    expect(await createGithubPr(options)).toMatchObject({ ok: false, error: expect.stringContaining('sem commit') });
    expect(order.some(line => line.startsWith('git push'))).toBe(false);
    expect(runGh).not.toHaveBeenCalled();
  });

  it.each([['HEAD'], [''], [null], [undefined], ['--delete'], ['a..b'], [branch]])('targetBranch %j é recusado', async targetBranch => {
    const { options, order, runGh } = setup({ targetBranch });
    expect(await createGithubPr(options)).toMatchObject({ ok: false });
    expect(order.some(line => line.startsWith('git push'))).toBe(false);
    expect(runGh).not.toHaveBeenCalled();
  });

  it('exige ramo isolado verificado (sem worktree, ramo principal ou HEAD divergente)', async () => {
    for (const override of [{ worktreePath: null }, { worktreePath: projectPath }, { branch: 'main' }, { branch: 'master' }, { branch: null }]) {
      const { options, runGh, order } = setup(override);
      expect((await createGithubPr(options)).ok, JSON.stringify(override)).toBe(false);
      expect(order.some(line => line.startsWith('git push'))).toBe(false);
      expect(runGh).not.toHaveBeenCalled();
    }
    const { options, order } = setup({}, { 'rev-parse': git('feat/outro\n') });
    expect(await createGithubPr(options)).toMatchObject({ ok: false, error: expect.stringContaining('confirmar o ramo') });
    expect(order).toEqual(['git rev-parse --abbrev-ref HEAD']);
  });

  it('sem URL do PR no stdout → erro, sem invalidar o cache', async () => {
    const onCreated = vi.fn();
    for (const stdout of ['', 'feito\n', 'https://example.com/o/r/pull/1\n', 'https://github.com/o/r/issues/1\n', 'veja https://github.com/o/r/pull/3 agora']) {
      const { options } = setup({ onCreated }, {}, gh(stdout));
      expect(await createGithubPr(options), stdout).toMatchObject({ ok: false, error: expect.stringContaining('endereço') });
    }
    expect(onCreated).not.toHaveBeenCalled();
  });

  it('usa a última linha que seja a URL do PR', async () => {
    const { options } = setup({}, {}, gh('https://github.com/o/r/pull/1\nhttps://github.com/o/r/pull/2\r\n'));
    expect(await createGithubPr(options)).toEqual({ ok: true, url: 'https://github.com/o/r/pull/2' });
  });

  it('gh ausente ou recusa → erro explicando que o ramo foi enviado', async () => {
    const missing = setup({}, {}, { code: 1, stdout: '', stderr: 'ENOENT', missing: true });
    expect(await createGithubPr(missing.options)).toMatchObject({ ok: false, error: expect.stringContaining('gh auth login') });
    const refused = setup({}, {}, gh('', 1, 'a pull request for branch "feat/entrega" into branch "main" already exists:\nhttps://github.com/o/r/pull/9'));
    expect(await createGithubPr(refused.options)).toMatchObject({ ok: false, error: expect.stringContaining('o GitHub recusou') });
  });
});

describe('spawnCapture (processo real: node em vez do gh)', () => {
  const node = process.execPath;
  const options = { timeoutMs: 5_000, maxBytes: 1024 };

  it('captura stdout e stderr em UTF-8 e o código de saída', async () => {
    const result = await spawnCapture(node, ['-e', 'process.stdout.write("ação ✓"); process.stderr.write("erro ç"); process.exitCode = 3'], process.cwd(), undefined, options);
    expect(result).toEqual({ code: 3, stdout: 'ação ✓', stderr: 'erro ç' });
  });

  it('entrega o texto pelo stdin (UTF-8) e fecha o stdin quando não há texto', async () => {
    const echo = 'let d="";process.stdin.setEncoding("utf8");process.stdin.on("data",c=>d+=c);process.stdin.on("end",()=>process.stdout.write("[" + d + "]"))';
    expect((await spawnCapture(node, ['-e', echo], process.cwd(), 'olá — corpo\nlinha 2', options)).stdout).toBe('[olá — corpo\nlinha 2]');
    expect((await spawnCapture(node, ['-e', echo], process.cwd(), undefined, options)).stdout).toBe('[]');
  });

  it('executável inexistente (ENOENT) vira resultado de falha, sem exceção', async () => {
    const result = await spawnCapture('codecraft-comando-que-nao-existe', [], process.cwd(), undefined, options);
    expect(result).toMatchObject({ code: 1, missing: true });
  });

  it('tempo esgotado encerra o filho e resolve', async () => {
    const started = Date.now();
    const result = await spawnCapture(node, ['-e', 'setInterval(()=>{},1000)'], process.cwd(), undefined, { timeoutMs: 300, maxBytes: 1024 });
    expect(result).toMatchObject({ code: 1, timedOut: true });
    expect(Date.now() - started).toBeLessThan(4_000);
  });

  it('passar do teto não parte caractere UTF-8 no corte', async () => {
    const result = await spawnCapture(node, ['-e', 'process.stdout.write("€".repeat(5000)); setInterval(()=>{},1000)'], process.cwd(), undefined, { timeoutMs: 5_000, maxBytes: 1024 });
    expect(result.stdout).not.toContain('\uFFFD');
    expect(Buffer.byteLength(result.stdout)).toBeLessThanOrEqual(1024);
    expect(Buffer.byteLength(result.stdout)).toBeGreaterThan(1020);
  });

  it('briefError esconde tokens do GitHub e cabeçalhos Authorization, não só credenciais em URL', () => {
    const token = 'ghp_' + 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8';
    expect(briefError(`remote: Invalid token ${token} for push`)).not.toContain(token);
    expect(briefError('fatal: github_pat_11ABCDEFG0123456789_abcdefghijklmnop expirado')).not.toContain('github_pat_11ABCDEFG');
    expect(briefError('erro: Authorization: Bearer abc.def.ghi recusado')).toBe('erro: Authorization: *** recusado');
    expect(briefError("fatal: unable to access 'https://user:segredo@github.com/o/r.git/'")).not.toContain('segredo');
    expect(briefError('linha 1\nfatal: última linha')).toBe('fatal: última linha');
  });

  it('passar do teto encerra o filho e avisa', async () => {
    const result = await spawnCapture(node, ['-e', 'process.stdout.write("a".repeat(50000)); setInterval(()=>{},1000)'], process.cwd(), undefined, { timeoutMs: 5_000, maxBytes: 1024 });
    expect(result.code).toBe(1);
    expect(result.stdout.length).toBeLessThanOrEqual(1024);
    expect(result.stderr).toMatch(/tamanho permitido/);
  });

  it('usa o diretório pedido e não usa shell (argumentos viram texto literal)', async () => {
    const result = await spawnCapture(node, ['-e', 'process.stdout.write(process.argv[1])', '& echo injetado'], process.cwd(), undefined, options);
    expect(result.stdout).toBe('& echo injetado');
  });
});
