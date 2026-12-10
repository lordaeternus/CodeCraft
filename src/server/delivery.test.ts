import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DeliveryFileView } from '../shared/types';
import {
  classifyFile, discardWorktree, evaluateTrust, extractVerificationChecks, inspectDelivery, mergeWorktree, pairImages, parsePorcelainZ,
  runGit as realRunGit, runGitDiffLimited, spawnLimited, utf8Prefix, type RunGit, type RunGitDiff,
} from './delivery';
import type { T3Projection, T3Thread, T3TurnItem } from './t3/api';

const file = (path: string): DeliveryFileView => ({ path, ...classifyFile(path), added: 0, removed: 0 });

it.each([
  ['src/web/resumo.test.tsx', 'testes', false, false], ['docs/ajuda.MD', 'documentacao', false, false],
  ['public/captura.WEBP', 'visual', false, true], ['src\\db\\migration.sql', 'dados', true, false],
  ['.env.local', 'seguranca', true, false], ['package.json', 'seguranca', true, false],
  ['src/security.ts', 'seguranca', true, false], ['src/server/entrega.ts', 'servidor', false, false],
  ['capturas/entrega.jpeg', 'outros', false, true],
] as const)('classifica %s', (path, category, sensitive, isImage) => {
  expect(classifyFile(path)).toEqual({ category, sensitive, isImage });
});

it('reconhece verificações e guarda o status mais recente pela ordem do turno', () => {
  const item = (ordinal: number, status: string, input: unknown, type = 'dynamic_tool'): T3TurnItem => (
    { id: String(ordinal), ordinal, status, input, type });
  expect(extractVerificationChecks([
    item(2, 'completed', 'npx vitest run', 'command_execution'), item(1, 'failed', { command: 'npx vitest run' }),
    item(3, 'waiting', { CommandLine: 'npm run typecheck' }), item(4, 'failed', 'npm run build'),
    item(5, 'completed', 'eslint src'), item(6, 'running', 'git status'), item(7, 'completed', 'pytest', 'assistant_message'),
  ])).toEqual([
    { label: 'Testes', command: 'npx vitest run', status: 'passou' },
    { label: 'Verificação de tipos', command: 'npm run typecheck', status: 'rodando' },
    { label: 'Compilação (build)', command: 'npm run build', status: 'falhou' },
    { label: 'Lint', command: 'eslint src', status: 'passou' },
  ]);
});

describe('extractVerificationChecks (H2 e LIVE-4)', () => {
  const run = (ordinal: number, status: string, command: string, exitCode?: number): T3TurnItem => (
    { id: String(ordinal), ordinal, status, input: command, type: 'command_execution', ...(exitCode !== undefined && { exitCode }) });
  const statusOf = (...items: T3TurnItem[]) => extractVerificationChecks(items).map(check => check.status);

  it.each(['failed', 'cancelled', 'interrupted'])('marca %s como falhou', status => {
    expect(statusOf(run(1, status, 'npm test'))).toEqual(['falhou']);
  });

  it('marca exitCode diferente de zero como falhou mesmo com status completed', () => {
    expect(statusOf(run(1, 'completed', 'npm test', 1))).toEqual(['falhou']);
    expect(statusOf(run(1, 'completed', 'npm test', 127))).toEqual(['falhou']);
  });

  it('só passou quando completed com exitCode ausente ou 0', () => {
    expect(statusOf(run(1, 'completed', 'npm test'), run(2, 'completed', 'npm run build', 0))).toEqual(['passou', 'passou']);
  });

  it.each(['running', 'pending', 'waiting'])('marca %s como rodando', status => {
    expect(statusOf(run(1, status, 'npm test'))).toEqual(['rodando']);
  });

  it('ignora idle e estados desconhecidos em vez de dar falso verde', () => {
    expect(extractVerificationChecks([run(1, 'idle', 'npm test'), run(2, 'estranho', 'npm run build')])).toEqual([]);
  });

  it('mantém o histórico, mas a execução mais recente da categoria vale', () => {
    const checks = extractVerificationChecks([run(1, 'completed', 'npm test', 1), run(2, 'completed', 'npx vitest run src/a.test.ts', 0)]);
    expect(checks).toEqual([
      { label: 'Testes', command: 'npm test', status: 'falhou', superseded: true },
      { label: 'Testes', command: 'npx vitest run src/a.test.ts', status: 'passou' },
    ]);
    const trust = evaluateTrust({ checks, files: [], threadState: 'concluido', uncommittedCount: 0, hasFailedTools: false });
    expect(trust.trust).toBe('amarelo');
    expect(trust.trustReasons).toEqual([expect.stringContaining('uma execução anterior falhou (npm test)')]);
  });

  it('não esconde a falha se a categoria ainda está rodando ou se a falha é a mais recente', () => {
    expect(extractVerificationChecks([run(1, 'failed', 'npm test'), run(2, 'running', 'npx vitest run')]).map(check => check.superseded)).toEqual([undefined, undefined]);
    expect(extractVerificationChecks([run(1, 'completed', 'npx vitest run'), run(2, 'interrupted', 'npm test')]).map(check => check.superseded)).toEqual([undefined, undefined]);
    const checks = extractVerificationChecks([run(1, 'completed', 'npx vitest run'), run(2, 'cancelled', 'npm test')]);
    expect(evaluateTrust({ checks, files: [], threadState: 'concluido', uncommittedCount: 0, hasFailedTools: false }).trust).toBe('vermelho');
  });

  it('não supera falha de outra categoria', () => {
    const checks = extractVerificationChecks([run(1, 'failed', 'npm run build'), run(2, 'completed', 'npm test')]);
    expect(checks.find(check => check.label === 'Compilação (build)')).toEqual({ label: 'Compilação (build)', command: 'npm run build', status: 'falhou' });
  });
});

it('avalia confiança e explica verificações, alterações e falhas', () => {
  const check = { label: 'Testes', command: 'npm test', status: 'passou' } as const;
  const input = { checks: [check], files: [file('src/teste.ts')], threadState: 'concluido', uncommittedCount: 0, hasFailedTools: false } as const;
  expect(evaluateTrust(input)).toMatchObject({ trust: 'verde', trustHeadline: 'Pronto para aceitar' });
  expect(evaluateTrust({ ...input, checks: [] })).toMatchObject({ trust: 'amarelo', trustReasons: ['Nenhuma verificação foi encontrada.'] });
  expect(evaluateTrust({ ...input, checks: [{ ...check, status: 'rodando' }] }).trust).toBe('amarelo');
  expect(evaluateTrust({ ...input, files: [file('package.json')], uncommittedCount: 2, hasFailedTools: true })).toMatchObject({
    trust: 'amarelo', trustReasons: ['Mexeu em arquivo sensível (package.json).', 'Há 2 arquivos sem commit no ramo.', 'Houve falha em uma ferramenta durante a missão.'],
  });
  expect(evaluateTrust({ ...input, checks: [{ ...check, status: 'falhou' }] }).trust).toBe('vermelho');
  expect(evaluateTrust({ ...input, threadState: 'falhou' }).trust).toBe('vermelho');
});

it('pareia imagens em português e inglês sem perder as imagens soltas', () => {
  expect(pairImages(['tela/painel-antes.png', 'tela/painel-depois.png', 'perfil-after.webp', 'perfil-before.webp',
    'outra/painel-antes.png', 'isolada.jpg', 'nao-e-imagem.svg'].map(file))).toEqual([
    { label: 'painel', beforeFile: 'tela/painel-antes.png', afterFile: 'tela/painel-depois.png' },
    { label: 'perfil', beforeFile: 'perfil-before.webp', afterFile: 'perfil-after.webp' },
    { label: 'painel-antes.png', beforeFile: null, afterFile: 'outra/painel-antes.png' },
    { label: 'isolada.jpg', beforeFile: null, afterFile: 'isolada.jpg' },
  ]);
});

it('pareia imagens ignorando maiúsculas e preserva os caminhos originais (M13)', () => {
  expect(pairImages(['Tela/Painel-ANTES.PNG', 'tela/painel-Depois.png', 'Perfil-BEFORE.webp', 'perfil-After.WEBP'].map(file))).toEqual([
    { label: 'painel', beforeFile: 'Tela/Painel-ANTES.PNG', afterFile: 'tela/painel-Depois.png' },
    { label: 'perfil', beforeFile: 'Perfil-BEFORE.webp', afterFile: 'perfil-After.WEBP' },
  ]);
});

describe('parsePorcelainZ', () => {
  it('lê entradas NUL-separadas e pula o caminho antigo de renomeações e cópias', () => {
    expect(parsePorcelainZ(' M src/a.ts\0R  novo.ts\0velho.ts\0?? docs/ç nova.md\0C  copia.ts\0origem.ts\0')).toEqual([
      { xy: ' M', path: 'src/a.ts' }, { xy: 'R ', path: 'novo.ts' }, { xy: '??', path: 'docs/ç nova.md' }, { xy: 'C ', path: 'copia.ts' },
    ]);
    expect(parsePorcelainZ('')).toEqual([]);
  });
});

const success = { code: 0, stdout: '', stderr: '' };
const failure = { code: 1, stdout: '', stderr: '' };
const setup = () => {
  const projectPath = path.resolve('projeto-duble');
  const worktreePath = path.resolve('ramo-duble');
  const branch = 'feat/entrega';
  return { projectPath, worktreePath, branch, runGit: vi.fn<RunGit>().mockResolvedValue(success)
    .mockResolvedValueOnce({ ...success, stdout: `${branch}\n` }) };
};

type Reply = { code: number; stdout?: string };
/** Substitui o dublê por um roteiro: `answer` decide casos especiais; o resto é sucesso, com os ramos certos no rev-parse. */
function scripted(opts: ReturnType<typeof setup>, answer: (cwd: string, args: string[], input?: string) => Reply | undefined) {
  opts.runGit.mockReset().mockImplementation(async (cwd, args, input) => {
    const given = answer(cwd, args, input);
    if (given) return { code: given.code, stdout: given.stdout ?? '', stderr: '' };
    if (args[0] === 'rev-parse' && args[1] === '--abbrev-ref') return { ...success, stdout: cwd === opts.worktreePath ? `${opts.branch}\n` : 'main\n' };
    return success;
  });
}

describe('mergeWorktree', () => {
  it('verifica ambas as árvores antes de aplicar o ramo', async () => {
    const opts = setup();
    scripted(opts, () => undefined);
    expect(await mergeWorktree(opts)).toEqual({ ok: true, message: 'Ramo aplicado ao projeto principal com sucesso.', cleanedUp: false });
    // Contrato novo: merge --no-commit + commit com a mensagem pelo stdin (texto livre nunca vai em argumento).
    expect(opts.runGit.mock.calls).toEqual([
      [opts.worktreePath, ['rev-parse', '--abbrev-ref', 'HEAD']],
      [opts.worktreePath, ['status', '--porcelain']], [opts.projectPath, ['status', '--porcelain']],
      [opts.projectPath, ['rev-parse', '--abbrev-ref', 'HEAD']],
      [opts.projectPath, ['merge', '--no-ff', '--no-commit', opts.branch]],
      [opts.projectPath, ['commit', '-F', '-'], `CodeCraft: aplicar ${opts.branch}\n`],
    ]);
  });

  it.each([['ramo isolado', 1], ['projeto principal', 2]])('bloqueia se o %s estiver sujo', async (folder, calls) => {
    const opts = setup();
    if (calls === 2) opts.runGit.mockResolvedValueOnce(success);
    opts.runGit.mockResolvedValueOnce({ ...success, stdout: '?? arquivo.txt\n' });
    expect(await mergeWorktree(opts)).toEqual({ ok: false, error: expect.stringContaining(folder) });
    expect(opts.runGit.mock.calls).toEqual([
      [opts.worktreePath, ['rev-parse', '--abbrev-ref', 'HEAD']],
      [opts.worktreePath, ['status', '--porcelain']],
      ...(calls === 2 ? [[opts.projectPath, ['status', '--porcelain']]] : []),
    ]);
  });

  it.each(['main', 'master', 'HEAD', 'MAIN', 'Master', 'head', '-ramo', 'feat/../ramo'])('bloqueia o ramo %s sem chamar Git', async branch => {
    const opts = setup();
    expect(await mergeWorktree({ ...opts, branch })).toMatchObject({ ok: false });
    expect(opts.runGit).not.toHaveBeenCalled();
  });

  it('bloqueia quando não há worktree separada ou o status falha', async () => {
    const opts = setup();
    expect(await mergeWorktree({ ...opts, worktreePath: opts.projectPath })).toMatchObject({ ok: false });
    expect(await mergeWorktree({ ...opts, worktreePath: null })).toMatchObject({ ok: false });
    expect(opts.runGit).not.toHaveBeenCalled();
    opts.runGit.mockResolvedValueOnce(failure);
    expect(await mergeWorktree(opts)).toMatchObject({ ok: false });
    expect(opts.runGit.mock.calls).toEqual([
      [opts.worktreePath, ['rev-parse', '--abbrev-ref', 'HEAD']],
      [opts.worktreePath, ['status', '--porcelain']],
    ]);
  });

  it('aborta o merge em conflito (MERGE_HEAD presente) e devolve os arquivos em conflito lidos antes do abort', async () => {
    const opts = setup();
    scripted(opts, (_cwd, args) => args[0] === 'merge' && args[1] !== '--abort' ? { code: 1 }
      : args[0] === 'diff' ? { code: 0, stdout: 'src/a.ts\0docs/b.md\0' } : undefined);
    expect(await mergeWorktree(opts)).toEqual({
      ok: false, conflicts: ['src/a.ts', 'docs/b.md'], error: 'Houve conflito ao juntar o ramo. O projeto principal não foi alterado.',
    });
    const calls = opts.runGit.mock.calls.map(([, args]) => args[0] === 'rev-parse' ? `rev-parse ${args[1]}` : args.slice(0, 2).join(' '));
    expect(calls.slice(-4)).toEqual(['merge --no-ff', 'diff --name-only', 'rev-parse -q', 'merge --abort']);
    expect(opts.runGit).toHaveBeenLastCalledWith(opts.projectPath, ['merge', '--abort']);
  });

  it('não chama merge --abort quando a falha não deixou MERGE_HEAD (M14)', async () => {
    const opts = setup();
    scripted(opts, (_cwd, args) => args[0] === 'merge' ? { code: 1 } : args[0] === 'rev-parse' && args[1] === '-q' ? { code: 1 } : undefined);
    expect(await mergeWorktree(opts)).toEqual({ ok: false, conflicts: [], error: 'Não foi possível juntar o ramo. O projeto principal não foi alterado.' });
    expect(opts.runGit.mock.calls.some(([, args]) => args.includes('--abort'))).toBe(false);
  });

  it('avisa quando o abort também falha', async () => {
    const opts = setup();
    scripted(opts, (_cwd, args) => args[0] === 'merge' ? { code: 1 } : undefined);
    opts.runGit.mockImplementation(async (cwd, args) => {
      if (args.includes('--abort') || args[0] === 'merge') return failure;
      if (args[0] === 'rev-parse' && args[1] === '--abbrev-ref') return { ...success, stdout: cwd === opts.worktreePath ? `${opts.branch}\n` : 'main\n' };
      return success;
    });
    expect(await mergeWorktree(opts)).toMatchObject({ ok: false, error: expect.stringContaining('nem confirmar o cancelamento') });
  });

  it.each([
    ['com conflito: desfaz com reset --merge', ['src/a.ts'], 'UU src/a.ts\n', true, true],
    ['recusado e projeto limpo: nada a desfazer', [], '', false, true],
    // Alguém fez `git add` entre a checagem e o squash: o Git recusa e as alterações são do usuário — nunca descartar.
    ['recusado com alterações alheias: não descarta nada e pede conferência', [], 'M  outro.ts\n', false, false],
  ] as const)('squash com falha — %s', async (_name, conflicts, statusAfter, expectReset, expectUndone) => {
    const opts = setup();
    let merged = false;
    scripted(opts, (_cwd, args) => {
      if (args[0] === 'merge') { merged = true; return { code: 1 }; }
      if (args[0] === 'status') return { code: 0, stdout: merged ? statusAfter : '' };
      if (args[0] === 'diff') return { code: 0, stdout: conflicts.map(file => `${file}\0`).join('') };
      return undefined;
    });
    const result = await mergeWorktree({ ...opts, strategy: 'squash' });
    expect(result).toMatchObject({ ok: false, conflicts });
    if (!result.ok) expect(result.error.includes('não foi alterado')).toBe(expectUndone);
    expect(opts.runGit.mock.calls.some(([, args]) => args.join(' ') === 'reset --merge')).toBe(expectReset);
    expect(opts.runGit.mock.calls.some(([, args]) => args.includes('--abort'))).toBe(false);
  });

  it('serializa operações no mesmo projeto: a segunda só começa quando a primeira termina', async () => {
    const opts = setup();
    let release: () => void = () => {};
    const gate = new Promise<void>(resolve => { release = resolve; });
    const order: string[] = [];
    scripted(opts, (_cwd, args) => {
      if (args[0] === 'merge') order.push('merge');
      if (args[0] === 'commit') order.push('commit');
      return undefined;
    });
    const inner = opts.runGit.getMockImplementation()!;
    let first = true;
    opts.runGit.mockImplementation(async (cwd, args, input) => {
      if (args[0] === 'commit' && first) { first = false; await gate; }
      return inner(cwd, args, input);
    });
    const a = mergeWorktree(opts);
    const b = mergeWorktree(opts);
    try {
      // A primeira está parada no commit; a segunda não pode ter começado o merge dela.
      await vi.waitFor(() => expect(order).toEqual(['merge']));
      for (let tick = 0; tick < 5; tick++) await new Promise(resolve => setImmediate(resolve));
      expect(order).toEqual(['merge']);
    } finally {
      release();
    }
    await Promise.all([a, b]);
    expect(order).toEqual(['merge', 'commit', 'merge', 'commit']);
  });

  it.each(['merge', 'squash'] as const)('desfaz o estado e não limpa nada se o commit falhar (%s)', async strategy => {
    const opts = setup();
    let merged = false;
    scripted(opts, (_cwd, args) => {
      if (args[0] === 'merge') { merged = true; return undefined; }
      if (args[0] === 'commit') return { code: 1 };
      if (args[0] === 'status') return { code: 0, stdout: merged ? 'M  src/a.ts\n' : '' };
      return undefined;
    });
    expect(await mergeWorktree({ ...opts, strategy, cleanupWorktree: true })).toEqual({
      ok: false, conflicts: [], error: expect.stringContaining('Não consegui criar o commit'),
    });
    expect(opts.runGit.mock.calls.some(([, args]) => args.join(' ') === (strategy === 'merge' ? 'merge --abort' : 'reset --merge'))).toBe(true);
    expect(opts.runGit.mock.calls.some(([, args]) => args[0] === 'worktree' || args[0] === 'branch')).toBe(false);
  });

  it('merge normal com limpeza apaga a pasta e o ramo com branch -d', async () => {
    const opts = setup();
    scripted(opts, () => undefined);
    expect(await mergeWorktree({ ...opts, cleanupWorktree: true })).toEqual({
      ok: true, message: 'Ramo aplicado ao projeto principal com sucesso.', cleanedUp: true,
    });
    expect(opts.runGit.mock.calls.slice(-2)).toEqual([
      [opts.projectPath, ['worktree', 'remove', '--force', opts.worktreePath]], [opts.projectPath, ['branch', '-d', opts.branch]],
    ]);
  });

  it('squash com limpeza usa merge --squash, commit pelo stdin e branch -D', async () => {
    const opts = setup();
    scripted(opts, () => undefined);
    expect(await mergeWorktree({ ...opts, strategy: 'squash', cleanupWorktree: true })).toMatchObject({ ok: true, cleanedUp: true });
    expect(opts.runGit.mock.calls.slice(4)).toEqual([
      [opts.projectPath, ['merge', '--squash', opts.branch]],
      [opts.projectPath, ['commit', '-F', '-'], `CodeCraft: aplicar ${opts.branch}\n`],
      [opts.projectPath, ['worktree', 'remove', '--force', opts.worktreePath]],
      [opts.projectPath, ['branch', '-D', opts.branch]],
    ]);
  });

  it('manda a mensagem do usuário só pelo stdin, aparada, e nunca como argumento', async () => {
    const opts = setup();
    scripted(opts, () => undefined);
    const commitMessage = '  Entrega do painel -m "--amend" $(rm)  ';
    expect(await mergeWorktree({ ...opts, commitMessage })).toMatchObject({ ok: true });
    expect(opts.runGit).toHaveBeenCalledWith(opts.projectPath, ['commit', '-F', '-'], 'Entrega do painel -m "--amend" $(rm)\n');
    expect(opts.runGit.mock.calls.filter(([, args]) => args.join(' ').includes('Entrega'))).toEqual([]);
  });

  it.each(['', 'HEAD'])('recusa aplicar com o projeto principal sem ramo (HEAD destacado: "%s") sem tocar no repo', async head => {
    const opts = setup();
    scripted(opts, (cwd, args) => cwd === opts.projectPath && args[0] === 'rev-parse' ? { code: 0, stdout: head ? `${head}\n` : '\n' } : undefined);
    expect(await mergeWorktree(opts)).toEqual({ ok: false, error: expect.stringContaining('sem ramo') });
    expect(opts.runGit.mock.calls.some(([, args]) => ['merge', 'commit'].includes(args[0]))).toBe(false);
  });

  it('recusa aplicar se não conseguir ler o ramo do projeto principal', async () => {
    const opts = setup();
    scripted(opts, (cwd, args) => cwd === opts.projectPath && args[0] === 'rev-parse' ? { code: 1 } : undefined);
    expect(await mergeWorktree(opts)).toEqual({ ok: false, error: 'Não consegui verificar o ramo do projeto principal.' });
    expect(opts.runGit.mock.calls.some(([, args]) => args[0] === 'merge')).toBe(false);
  });

  it.each([['worktree remove', 'worktree'], ['branch', 'branch']])('falha na limpeza (%s) não desfaz o merge: ok com aviso', async (_nome, command) => {
    const opts = setup();
    scripted(opts, (_cwd, args) => args[0] === command ? { code: 1 } : undefined);
    const result = await mergeWorktree({ ...opts, cleanupWorktree: true });
    expect(result).toEqual({ ok: true, message: expect.any(String), cleanedUp: false, warning: expect.stringContaining('O ramo foi aplicado') });
    expect(opts.runGit.mock.calls.some(([, args]) => args.includes('--abort') || args.join(' ') === 'reset --merge')).toBe(false);
  });

  it('um erro lançado pelo Git na limpeza também vira aviso, não falha', async () => {
    const opts = setup();
    scripted(opts, () => undefined);
    const answer = opts.runGit.getMockImplementation()!;
    opts.runGit.mockImplementation(async (cwd, args, input) => { if (args[0] === 'worktree') throw new Error('x'); return answer(cwd, args, input); });
    expect(await mergeWorktree({ ...opts, cleanupWorktree: true })).toMatchObject({ ok: true, cleanedUp: false, warning: expect.any(String) });
  });

  it('nunca apaga o ramo atual do projeto principal', async () => {
    const opts = setup();
    scripted(opts, (cwd, args) => cwd === opts.projectPath && args[0] === 'rev-parse' ? { code: 0, stdout: `${opts.branch}\n` } : undefined);
    expect(await mergeWorktree({ ...opts, cleanupWorktree: true })).toMatchObject({ ok: true, cleanedUp: false, warning: expect.any(String) });
    expect(opts.runGit.mock.calls.some(([, args]) => args[0] === 'worktree' || args[0] === 'branch')).toBe(false);
  });
});

describe('discardWorktree', () => {
  it.each(['limpas', 'sujas'])('remove a pasta e depois apaga o ramo com árvores %s', async (estado) => {
    const opts = setup();
    opts.runGit.mockImplementation(async (_cwd, [command]) =>
      command === 'status' && estado === 'sujas' ? { ...success, stdout: '?? arquivo.txt\n' } : success);
    expect(await discardWorktree(opts)).toMatchObject({ ok: true });
    expect(opts.runGit.mock.calls).toEqual([
      [opts.worktreePath, ['rev-parse', '--abbrev-ref', 'HEAD']],
      [opts.projectPath, ['worktree', 'remove', '--force', opts.worktreePath]], [opts.projectPath, ['branch', '-D', opts.branch]],
    ]);
  });

  it.each(['main', 'MAIN', 'Master', 'head'])('recusa descartar %s sem chamar Git', async branch => {
    const opts = setup();
    expect(await discardWorktree({ ...opts, branch })).toMatchObject({ ok: false });
    expect(opts.runGit).not.toHaveBeenCalled();
  });

  it('não apaga o ramo se a remoção da worktree falhar', async () => {
    const opts = setup();
    opts.runGit.mockResolvedValueOnce(failure);
    expect(await discardWorktree(opts)).toMatchObject({ ok: false });
    expect(opts.runGit.mock.calls).toEqual([
      [opts.worktreePath, ['rev-parse', '--abbrev-ref', 'HEAD']],
      [opts.projectPath, ['worktree', 'remove', '--force', opts.worktreePath]],
    ]);
  });
});

const confirmarRamo = 'Não consegui confirmar o ramo isolado. Abra o boletim de novo antes de continuar.';
describe.each([['aplicar', mergeWorktree], ['descartar', discardWorktree]] as const)('ao %s o ramo', (_nome, action) => {
  it.each([
    ['o ramo mudou', { ...success, stdout: 'feat/outro\n' }],
    ['o Git não conseguiu verificar o ramo', failure],
  ] as const)('recusa sem alterar nada quando %s', async (_motivo, head) => {
    const opts = setup();
    opts.runGit.mockReset().mockResolvedValueOnce(head);
    expect(await action(opts)).toEqual({ ok: false, error: confirmarRamo });
    expect(opts.runGit).toHaveBeenCalledExactlyOnceWith(opts.worktreePath, ['rev-parse', '--abbrev-ref', 'HEAD']);
  });

  it('recusa sem alterar nada se a consulta do ramo for rejeitada', async () => {
    const opts = setup();
    opts.runGit.mockReset().mockRejectedValueOnce(new Error('Falha ao executar Git.'));
    expect(await action(opts)).toEqual({ ok: false, error: confirmarRamo });
    expect(opts.runGit).toHaveBeenCalledExactlyOnceWith(opts.worktreePath, ['rev-parse', '--abbrev-ref', 'HEAD']);
  });
});

describe('inspectDelivery', () => {
  const projectPath = path.resolve('projeto-inspecao');
  const worktreePath = path.resolve('ramo-inspecao');
  const branch = 'feat/entrega';
  const base = 'b'.repeat(40);
  const thread = { id: 't1', projectId: 'p1', title: 'Missão', status: 'completed', worktreePath, branch, lineage: { parentThreadId: null } } as unknown as T3Thread;
  const projection = { turnItems: [], messages: [], subagents: [], providerTurns: [] } as T3Projection;

  function setupInspect({ target = 'main', status = '', mergeBases = { master: base } as Record<string, string> } = {}) {
    const git = vi.fn<RunGit>(async (cwd, args) => {
      if (args[0] === 'status') return { code: 0, stdout: status, stderr: '' };
      if (args[0] === 'rev-parse') return { code: 0, stdout: cwd === projectPath ? `${target}\n` : `${branch}\n`, stderr: '' };
      if (args[0] === 'merge-base') {
        const hash = mergeBases[args[2]];
        return { code: hash ? 0 : 1, stdout: hash ? `${hash}\n` : '', stderr: '' };
      }
      return { code: 0, stdout: '', stderr: '' };
    });
    const diff = vi.fn<RunGitDiff>().mockResolvedValue({ ok: true, text: 'diff --git a/x b/x\n', truncated: false });
    const inspect = (extra: Partial<Parameters<typeof inspectDelivery>[0]> = {}) =>
      inspectDelivery({ thread, projection, projectPath, projectTitle: 'Projeto', runGit: git, runDiff: diff, ...extra });
    return { git, diff, inspect, mergeBaseCalls: () => git.mock.calls.filter(([, args]) => args[0] === 'merge-base').map(([, args]) => args[2]) };
  }

  it('lista arquivos não rastreados (H3) em files, sensitive, imagens e contagem, entendendo o formato -z', async () => {
    const { git, inspect } = setupInspect({ status: ' M src/a.ts\0?? docs/novo.md\0?? .env.local\0?? tela/painel-antes.png\0'
      + '?? tela/painel-depois.png\0R  novo.ts\0velho.ts\0?? src/db/migration.sql\0' });
    git.mockImplementation(async (cwd, args) => {
      if (args[0] === 'status') return { code: 0, stderr: '', stdout: ' M src/a.ts\0?? docs/novo.md\0?? .env.local\0?? tela/painel-antes.png\0'
        + '?? tela/painel-depois.png\0R  novo.ts\0velho.ts\0?? src/db/migration.sql\0' };
      if (args.includes('--numstat')) return { code: 0, stdout: '5\t1\tsrc/a.ts\0', stderr: '' };
      if (args[0] === 'rev-parse') return { code: 0, stdout: cwd === projectPath ? 'main\n' : `${branch}\n`, stderr: '' };
      return { code: 1, stdout: '', stderr: '' };
    });
    const report = await inspect();
    expect(git).toHaveBeenCalledWith(worktreePath, ['status', '--porcelain', '-z', '-uall']);
    expect(report.files.map(file => [file.path, file.untracked ?? false])).toEqual([
      ['src/a.ts', false], ['docs/novo.md', true], ['.env.local', true], ['tela/painel-antes.png', true],
      ['tela/painel-depois.png', true], ['src/db/migration.sql', true],
    ]);
    expect(report.files.find(file => file.path === '.env.local')).toMatchObject({ sensitive: true, added: 0, removed: 0, untracked: true });
    expect(report.files.find(file => file.path === 'src/db/migration.sql')).toMatchObject({ category: 'dados', sensitive: true });
    expect(report.trustReasons).toEqual(expect.arrayContaining(['Mexeu em arquivo sensível (.env.local).', 'Mexeu em arquivo sensível (src/db/migration.sql).']));
    expect(report.images).toEqual([{ label: 'painel', beforeFile: 'tela/painel-antes.png', afterFile: 'tela/painel-depois.png' }]);
    expect(report.uncommittedCount).toBe(7);
    expect(report.categoryCounts.dados).toBe(1);
  });

  it('devolve o caminho do ramo isolado só quando ele é separado do projeto (botão do VS Code)', async () => {
    const { inspect } = setupInspect();
    expect((await inspect()).worktreePath).toBe(worktreePath);
    expect((await inspect({ thread: { ...thread, worktreePath: projectPath } as T3Thread })).worktreePath).toBeNull();
  });

  it('não duplica um arquivo já listado pelo diff', async () => {
    const { git, inspect } = setupInspect();
    git.mockImplementation(async (cwd, args) => {
      if (args[0] === 'status') return { code: 0, stdout: '?? src/a.ts\0', stderr: '' };
      if (args.includes('--numstat')) return { code: 0, stdout: '1\t0\tsrc/a.ts\0', stderr: '' };
      return { code: 0, stdout: cwd === projectPath ? 'main\n' : `${branch}\n`, stderr: '' };
    });
    expect((await inspect()).files).toEqual([expect.objectContaining({ path: 'src/a.ts', added: 1 })]);
  });

  it('usa o ramo de destino real (develop) na busca do merge-base (H4), sem repetir candidatos', async () => {
    const develop = setupInspect({ target: 'develop', mergeBases: { develop: base } });
    const report = await develop.inspect();
    expect(develop.mergeBaseCalls()).toEqual(['develop']);
    expect(develop.git).toHaveBeenCalledWith(worktreePath, expect.arrayContaining(['diff', '--numstat', base]));
    expect(develop.diff).toHaveBeenCalledWith(worktreePath, expect.arrayContaining(['diff', base]), 200 * 1024);
    expect(report).toMatchObject({ targetBranch: 'develop', canMerge: true });

    const main = setupInspect({ target: 'main', mergeBases: {} });
    await main.inspect();
    expect(main.mergeBaseCalls()).toEqual(['main', 'master']);

    const other = setupInspect({ target: 'integração', mergeBases: { master: base } });
    await other.inspect();
    expect(other.mergeBaseCalls()).toEqual(['main', 'master']); // ref fora do padrão seguro é descartada
  });

  it('bloqueia aplicar com o projeto principal em HEAD destacado, mas ainda permite descartar', async () => {
    const detached = setupInspect({ target: 'HEAD' });
    const report = await detached.inspect();
    expect(report).toMatchObject({ canMerge: false, canDiscard: true, targetBranch: 'HEAD', mergeBlockedReason: expect.stringContaining('sem ramo') });
    expect(detached.mergeBaseCalls()).toEqual(['main', 'master']); // 'HEAD' nunca é candidato
  });

  it('diff acima do limite chega truncado e nunca vazio (H5)', async () => {
    const { diff, inspect } = setupInspect();
    diff.mockResolvedValue({ ok: true, text: 'diff --git a/x b/x\n+linha', truncated: true });
    expect(await inspect()).toMatchObject({ diffText: 'diff --git a/x b/x\n+linha', diffTruncated: true });
    diff.mockResolvedValue({ ok: false, text: '', truncated: false });
    expect(await inspect()).toMatchObject({ diffText: '', diffTruncated: false });
  });
});

describe('diff limitado por streaming (H5)', () => {
  const node = (script: string, limit: number, cwd = os.tmpdir()) => spawnLimited(process.execPath, ['-e', script], cwd, limit);

  it('corta no limite, mata o filho e devolve texto não vazio', async () => {
    const result = await node("process.stdout.write('a'.repeat(2_000_000))", 1000);
    expect(result).toEqual({ ok: true, truncated: true, text: 'a'.repeat(1000) });
  });

  it('não espera o pipe fechar: corta mesmo se o processo continuar escrevendo, e o tempo limite resolve com ok:false', async () => {
    const started = Date.now();
    expect(await node("setInterval(() => process.stdout.write('b'.repeat(4096)), 1)", 100)).toEqual({ ok: true, truncated: true, text: 'b'.repeat(100) });
    const slow = await spawnLimited(process.execPath, ['-e', 'setTimeout(() => {}, 20000)'], os.tmpdir(), 100, 300);
    expect(slow).toEqual({ ok: false, truncated: false, text: '' });
    expect(Date.now() - started).toBeLessThan(10_000);
  });

  it('devolve tudo e ok quando cabe no limite; falha de saída vira ok:false', async () => {
    expect(await node("process.stdout.write('curto')", 1000)).toEqual({ ok: true, truncated: false, text: 'curto' });
    expect(await node("process.stdout.write('x'); process.exit(3)", 1000)).toMatchObject({ ok: false, truncated: false });
    expect(await spawnLimited('comando-que-nao-existe-codecraft', [], os.tmpdir(), 10)).toEqual({ ok: false, truncated: false, text: '' });
  });

  it.each([['é', 1001], ['€', 1000], ['😀', 1002]])('não parte o caractere UTF-8 %s ao cortar', async (char, limit) => {
    const result = await node(`process.stdout.write(${JSON.stringify(char)}.repeat(5000))`, limit);
    expect(result.truncated).toBe(true);
    expect(result.text).not.toContain('�');
    expect(result.text).toBe(char.repeat(result.text.length / char.length));
    expect(Buffer.byteLength(result.text)).toBeLessThanOrEqual(limit);
    expect(Buffer.byteLength(result.text)).toBeGreaterThan(limit - Buffer.byteLength(char));
  });

  it('utf8Prefix respeita o limite sem partir caracteres', () => {
    const bytes = Buffer.from('aé€😀', 'utf8'); // 1 + 2 + 3 + 4 bytes
    expect(utf8Prefix(bytes, 10)).toBe('aé€😀');
    expect(utf8Prefix(bytes, 9)).toBe('aé€');
    expect(utf8Prefix(bytes, 5)).toBe('aé');
    expect(utf8Prefix(bytes, 2)).toBe('a');
    expect(utf8Prefix(Buffer.from('é'), 1)).not.toBe('');
  });
});

describe('com Git real em pasta temporária', () => {
  const roots: string[] = [];
  afterEach(() => {
    for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' });
  const tryGit = (cwd: string, ...args: string[]) => spawnSync('git', args, { cwd, encoding: 'utf8' });

  /** Repositório `projeto` em `main` com um commit e uma worktree `ramo` na branch `feat/real` com um commit de trabalho. */
  function realRepo() {
    const root = mkdtempSync(path.join(os.tmpdir(), 'codecraft-test-'));
    roots.push(root);
    const projectPath = path.join(root, 'projeto');
    const worktreePath = path.join(root, 'ramo');
    mkdirSync(projectPath);
    git(projectPath, 'init', '-b', 'main');
    for (const [key, value] of [['user.name', 'Teste'], ['user.email', 'teste@example.com'], ['commit.gpgsign', 'false'], ['core.autocrlf', 'false']]) {
      git(projectPath, 'config', key, value);
    }
    writeFileSync(path.join(projectPath, 'a.txt'), 'base\n');
    git(projectPath, 'add', 'a.txt');
    git(projectPath, 'commit', '-m', 'base');
    git(projectPath, 'worktree', 'add', '-b', 'feat/real', worktreePath);
    writeFileSync(path.join(worktreePath, 'b.txt'), 'trabalho\n');
    git(worktreePath, 'add', 'b.txt');
    git(worktreePath, 'commit', '-m', 'trabalho do ramo');
    return { projectPath, worktreePath, branch: 'feat/real', runGit: realRunGit };
  }
  const parentsOfHead = (cwd: string) => git(cwd, 'rev-list', '--parents', '-n', '1', 'HEAD').trim().split(' ').length - 1;

  it('merge --no-ff --no-commit cria um commit com 2 pais mesmo quando o fast-forward seria possível, com a mensagem pelo stdin e limpeza (-d)', async () => {
    const repo = realRepo();
    const commitMessage = 'Entrega do painel: ação ç — revisão';
    expect(await mergeWorktree({ ...repo, strategy: 'merge', cleanupWorktree: true, commitMessage }))
      .toEqual({ ok: true, message: expect.any(String), cleanedUp: true });
    expect(parentsOfHead(repo.projectPath)).toBe(2);
    expect(git(repo.projectPath, 'log', '-1', '--format=%B').trim()).toBe(commitMessage);
    expect(readFileSync(path.join(repo.projectPath, 'b.txt'), 'utf8')).toBe('trabalho\n');
    expect(git(repo.projectPath, 'branch', '--list', repo.branch).trim()).toBe('');
    expect(existsSync(repo.worktreePath)).toBe(false);
    expect(git(repo.projectPath, 'status', '--porcelain').trim()).toBe('');
  }, 60_000);

  it('squash cria 1 commit com a mensagem padrão do CodeCraft e limpa com -D', async () => {
    const repo = realRepo();
    expect(await mergeWorktree({ ...repo, strategy: 'squash', cleanupWorktree: true })).toMatchObject({ ok: true, cleanedUp: true });
    expect(parentsOfHead(repo.projectPath)).toBe(1);
    expect(git(repo.projectPath, 'log', '-1', '--format=%s').trim()).toBe('CodeCraft: aplicar feat/real');
    expect(git(repo.projectPath, 'branch', '--list', repo.branch).trim()).toBe('');
    expect(existsSync(repo.worktreePath)).toBe(false);
  }, 60_000);

  it('sem limpeza mantém a pasta e o ramo', async () => {
    const repo = realRepo();
    expect(await mergeWorktree(repo)).toMatchObject({ ok: true, cleanedUp: false });
    expect(git(repo.projectPath, 'branch', '--list', repo.branch).trim()).not.toBe('');
    expect(existsSync(repo.worktreePath)).toBe(true);
  }, 60_000);

  it.each(['merge', 'squash'] as const)('conflito (%s): devolve os arquivos, desfaz tudo e deixa o projeto limpo', async strategy => {
    const repo = realRepo();
    writeFileSync(path.join(repo.worktreePath, 'a.txt'), 'versão do ramo\n');
    git(repo.worktreePath, 'commit', '-am', 'ramo mexe em a.txt');
    writeFileSync(path.join(repo.projectPath, 'a.txt'), 'versão do main\n');
    git(repo.projectPath, 'commit', '-am', 'main mexe em a.txt');
    const result = await mergeWorktree({ ...repo, strategy, cleanupWorktree: true });
    expect(result).toEqual({ ok: false, conflicts: ['a.txt'], error: expect.stringContaining('conflito') });
    expect(git(repo.projectPath, 'status', '--porcelain').trim()).toBe('');
    expect(tryGit(repo.projectPath, 'rev-parse', '-q', '--verify', 'MERGE_HEAD').status).not.toBe(0);
    expect(readFileSync(path.join(repo.projectPath, 'a.txt'), 'utf8')).toBe('versão do main\n');
    // O squash desfeito não pode deixar a mensagem preparada para o próximo commit manual.
    expect(existsSync(path.join(repo.projectPath, '.git', 'SQUASH_MSG'))).toBe(false);
    expect(existsSync(repo.worktreePath)).toBe(true);
    expect(git(repo.projectPath, 'branch', '--list', repo.branch).trim()).not.toBe('');
  }, 60_000);

  it('recusa aplicar com o projeto principal em HEAD destacado, sem alterar nada', async () => {
    const repo = realRepo();
    git(repo.projectPath, 'checkout', '--detach');
    const head = git(repo.projectPath, 'rev-parse', 'HEAD');
    expect(await mergeWorktree(repo)).toEqual({ ok: false, error: expect.stringContaining('sem ramo') });
    expect(git(repo.projectPath, 'rev-parse', 'HEAD')).toBe(head);
    expect(existsSync(path.join(repo.projectPath, 'b.txt'))).toBe(false);
  }, 60_000);

  it('o relatório de entrega enxerga arquivos novos não rastreados e o diff limitado', async () => {
    const repo = realRepo();
    writeFileSync(path.join(repo.worktreePath, 'novo-é.md'), 'oi\n');
    writeFileSync(path.join(repo.worktreePath, 'b.txt'), `${'linha longa de teste '.repeat(40)}\n`.repeat(20));
    const report = await inspectDelivery({
      thread: { id: 't', projectId: 'p', title: 'T', status: 'completed', worktreePath: repo.worktreePath, branch: repo.branch,
        lineage: { parentThreadId: null } } as unknown as T3Thread,
      projection: { turnItems: [], messages: [], subagents: [], providerTurns: [] } as T3Projection,
      projectPath: repo.projectPath, projectTitle: 'P', runGit: realRunGit,
      runDiff: (cwd, args) => runGitDiffLimited(cwd, args, 300),
    });
    expect(report.files).toEqual(expect.arrayContaining([expect.objectContaining({ path: 'novo-é.md', untracked: true, added: 0 })]));
    expect(report.diffTruncated).toBe(true);
    expect(report.diffText.length).toBeGreaterThan(0);
    expect(Buffer.byteLength(report.diffText)).toBeLessThanOrEqual(300);
    expect(report.targetBranch).toBe('main');
  }, 60_000);
});
