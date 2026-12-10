import { spawn } from 'node:child_process';
import type { CiState, GithubIssueView, GithubPrView, GithubProjectSnapshot } from '../shared/types';
import { utf8Prefix, withVerifiedWorktree, type RunGit } from './delivery';
import { safeCliText, safeGitRef } from './security';

export interface GhResult {
  code: number;
  stdout: string;
  stderr: string;
  /** O executável `gh` não existe nesta máquina (ENOENT). */
  missing?: boolean;
  /** O processo estourou o tempo limite e foi encerrado. */
  timedOut?: boolean;
}

/** `stdinText` (opcional) vai para o stdin do `gh`; sem ele o stdin é fechado. Texto livre do usuário só entra por aqui. */
export type RunGh = (cwd: string, args: string[], stdinText?: string) => Promise<GhResult>;

const GH_TIMEOUT_MS = 15_000;
const GH_MAX_BYTES = 2 * 1024 * 1024;

/**
 * Executa um comando acumulando stdout/stderr em UTF-8 (no máximo `maxBytes` cada). Sem `shell`; ao estourar o tempo ou o teto o filho
 * é encerrado e a promessa resolve na hora, sem depender do evento 'close' (um neto poderia segurar o pipe aberto no Windows).
 * `ENOENT` vira resultado `missing`, nunca exceção. O `command` é injetável para os testes.
 */
export function spawnCapture(command: string, args: string[], cwd: string, stdinText?: string,
  { timeoutMs = GH_TIMEOUT_MS, maxBytes = GH_MAX_BYTES }: { timeoutMs?: number; maxBytes?: number } = {}): Promise<GhResult> {
  return new Promise(resolve => {
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    let settled = false;
    let overflow = false;
    const finish = (result: Partial<GhResult> & { code: number }) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({
        // Guarda até `maxBytes + 1` bytes e recorta em `maxBytes` sem partir caractere UTF-8.
        stdout: utf8Prefix(Buffer.concat(out), maxBytes), stderr: utf8Prefix(Buffer.concat(err), maxBytes),
        ...(overflow && { stderr: 'A resposta do GitHub CLI passou do tamanho permitido.' }), ...result,
      });
    };
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(command, args, { cwd, windowsHide: true, shell: false, stdio: ['pipe', 'pipe', 'pipe'] });
    } catch (cause) {
      return resolve({ code: 1, stdout: '', stderr: cause instanceof Error ? cause.message : 'Falha ao iniciar o processo.',
        missing: (cause as NodeJS.ErrnoException)?.code === 'ENOENT' });
    }
    const stop = (result: Partial<GhResult> & { code: number }) => {
      child.stdout?.destroy();
      child.stderr?.destroy();
      child.kill();
      finish(result);
    };
    const timer = setTimeout(() => stop({ code: 1, timedOut: true }), timeoutMs);
    const collect = (chunks: Buffer[]) => {
      let size = 0;
      return (chunk: Buffer) => {
        if (settled) return;
        const room = Math.max(maxBytes + 1 - size, 0);
        chunks.push(chunk.length > room ? chunk.subarray(0, room) : chunk);
        size += Math.min(chunk.length, room);
        if (size > maxBytes) { overflow = true; stop({ code: 1 }); }
      };
    };
    child.stdout?.on('data', collect(out));
    child.stderr?.on('data', collect(err));
    child.stdin?.on('error', () => {});
    child.on('error', (cause: NodeJS.ErrnoException) => {
      out.length = 0;
      finish({ code: 1, stderr: cause.message, missing: cause.code === 'ENOENT' });
    });
    child.on('close', code => finish({ code: code ?? 1 }));
    child.stdin?.end(stdinText, 'utf8');
  });
}

export const runGh: RunGh = (cwd, args, stdinText) => spawnCapture('gh', args, cwd, stdinText);

const CHECK_OK = new Set(['SUCCESS', 'NEUTRAL', 'SKIPPED']);
const CHECK_FAIL = new Set(['FAILURE', 'ERROR', 'CANCELLED', 'TIMED_OUT', 'ACTION_REQUIRED', 'STARTUP_FAILURE']);
const CHECK_RUNNING = new Set(['PENDING', 'QUEUED', 'IN_PROGRESS', 'EXPECTED', 'WAITING']);

const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
const upper = (value: unknown): string => (typeof value === 'string' ? value.trim().toUpperCase() : '');

/** Classifica um item do `statusCheckRollup` (CheckRun: `status`+`conclusion`; StatusContext: `state`). Qualquer valor desconhecido vira 'desconhecido'. */
function classifyCheck(item: unknown): 'ok' | 'falha' | 'rodando' | 'desconhecido' {
  if (!isRecord(item)) return 'desconhecido';
  let value: string;
  if (typeof item.status === 'string') {
    // CheckRun: qualquer status diferente de COMPLETED ainda não terminou.
    if (upper(item.status) !== 'COMPLETED') return 'rodando';
    value = upper(item.conclusion);
  } else {
    value = upper(item.state); // StatusContext
  }
  if (CHECK_FAIL.has(value)) return 'falha';
  if (CHECK_RUNNING.has(value)) return 'rodando';
  return CHECK_OK.has(value) ? 'ok' : 'desconhecido';
}

/** Agrega o `statusCheckRollup` em um semáforo + texto legível. Valores desconhecidos nunca viram verde. */
export function summarizeChecks(rollup: unknown): { ci: CiState; ciSummary: string } {
  const items = Array.isArray(rollup) ? rollup : [];
  if (!items.length) return { ci: 'nenhum', ciSummary: 'Sem checks' };
  const count = { ok: 0, falha: 0, rodando: 0, desconhecido: 0 };
  for (const item of items) count[classifyCheck(item)]++;
  if (count.falha) return { ci: 'vermelho', ciSummary: count.falha === 1 ? '1 check falhou' : `${count.falha} checks falharam` };
  if (count.rodando || count.desconhecido) {
    const parts = [
      ...(count.rodando ? [`${count.rodando} rodando`] : []),
      ...(count.desconhecido ? [count.desconhecido === 1 ? '1 com estado desconhecido' : `${count.desconhecido} com estado desconhecido`] : []),
    ];
    return { ci: 'amarelo', ciSummary: parts.join(', ') };
  }
  return { ci: 'verde', ciSummary: `${count.ok}/${items.length} checks passaram` };
}

const text = (value: unknown, fallback = ''): string => (typeof value === 'string' ? value : fallback);
/** Só links https entram nos dados: a interface nunca recebe uma URL de outro esquema. */
const safeUrl = (value: unknown): string => (typeof value === 'string' && /^https:\/\/\S+$/i.test(value.trim()) ? value.trim() : '');
const BODY_PREVIEW_MAX = 280;

function parsePrs(raw: unknown): GithubPrView[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((item): GithubPrView[] => {
    if (!isRecord(item) || typeof item.number !== 'number' || !Number.isFinite(item.number)) return [];
    return [{
      number: item.number, title: text(item.title, '(sem título)'), state: text(item.state, 'OPEN'), branch: text(item.headRefName),
      url: safeUrl(item.url), isDraft: item.isDraft === true, reviewDecision: text(item.reviewDecision),
      ...summarizeChecks(item.statusCheckRollup), updatedAt: text(item.updatedAt),
    }];
  });
}

function bodyPreview(body: unknown): string {
  const clean = text(body).replace(/\s+/g, ' ').trim();
  return clean.length > BODY_PREVIEW_MAX ? `${clean.slice(0, BODY_PREVIEW_MAX - 1).trimEnd()}…` : clean;
}

function parseIssues(raw: unknown): GithubIssueView[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((item): GithubIssueView[] => {
    if (!isRecord(item) || typeof item.number !== 'number' || !Number.isFinite(item.number)) return [];
    const labels = Array.isArray(item.labels)
      ? item.labels.flatMap(label => (typeof label === 'string' ? [label] : isRecord(label) && typeof label.name === 'string' ? [label.name] : []))
      : [];
    return [{
      number: item.number, title: text(item.title, '(sem título)'), url: safeUrl(item.url), labels,
      bodyPreview: bodyPreview(item.body), updatedAt: text(item.updatedAt),
    }];
  });
}

const OPTIONAL = 'A integração com o GitHub é opcional';
const REASONS = {
  missing: `O GitHub CLI (gh) não está instalado. ${OPTIONAL}; para ativar, instale o gh e rode "gh auth login".`,
  auth: `O GitHub CLI não está autenticado. ${OPTIONAL}; para ativar, rode "gh auth login" no terminal.`,
  remote: `Este projeto não tem um remote do GitHub. ${OPTIONAL}; para ativar, adicione um remote do GitHub (origin) ao repositório.`,
  timeout: 'O GitHub demorou demais para responder. Tente atualizar em instantes.',
  invalid: 'O GitHub respondeu de um jeito inesperado. Tente atualizar em instantes.',
  generic: `Não consegui consultar o GitHub agora. ${OPTIONAL}; confira "gh auth status" e a conexão e tente atualizar.`,
};

function failureReason(result: GhResult): string {
  if (result.missing) return REASONS.missing;
  if (result.timedOut) return REASONS.timeout;
  if (/gh auth login|not logged in|authentication|GH_TOKEN|GITHUB_TOKEN|HTTP 401|bad credentials/i.test(result.stderr)) return REASONS.auth;
  if (/no git remotes|none of the git remotes|not a git repository|could not resolve to a repository|no github remotes/i.test(result.stderr)) return REASONS.remote;
  return REASONS.generic;
}

const PR_FIELDS = 'number,title,state,headRefName,url,isDraft,reviewDecision,statusCheckRollup,updatedAt';
const ISSUE_FIELDS = 'number,title,state,labels,url,body,updatedAt';

function parseJson(result: GhResult): unknown | undefined {
  try { return JSON.parse(result.stdout); } catch { return undefined; }
}

/**
 * PRs e issues abertos do projeto via `gh`. Nunca lança: `gh` ausente, sem login, sem remote GitHub, tempo esgotado ou
 * resposta inválida viram `available: false` com um motivo calmo em português.
 */
export async function fetchGithubProject(cwd: string, run: RunGh, now: () => Date = () => new Date()): Promise<GithubProjectSnapshot> {
  const fetchedAt = now().toISOString();
  const unavailable = (reason: string): GithubProjectSnapshot => ({ available: false, reason, repo: null, prs: [], issues: [], fetchedAt });
  const safeRun = (args: string[]): Promise<GhResult> => run(cwd, args).catch(() => ({ code: 1, stdout: '', stderr: '' }));
  const [repoResult, prResult, issueResult] = await Promise.all([
    safeRun(['repo', 'view', '--json', 'nameWithOwner']),
    safeRun(['pr', 'list', '--state', 'open', '--limit', '15', '--json', PR_FIELDS]),
    safeRun(['issue', 'list', '--state', 'open', '--limit', '20', '--json', ISSUE_FIELDS]),
  ]);
  if (repoResult.code !== 0) return unavailable(failureReason(repoResult));
  const repoJson = parseJson(repoResult);
  const repo = isRecord(repoJson) && typeof repoJson.nameWithOwner === 'string' && /^[\w.-]+\/[\w.-]+$/.test(repoJson.nameWithOwner)
    ? repoJson.nameWithOwner : null;
  if (!repo) return unavailable(REASONS.invalid);
  if (prResult.code !== 0) return unavailable(failureReason(prResult));
  const prsJson = parseJson(prResult);
  if (!Array.isArray(prsJson)) return unavailable(REASONS.invalid);
  let issues: GithubIssueView[] = [];
  if (issueResult.code !== 0) {
    // Repositório com Issues desligadas continua útil para os PRs.
    if (!/disabled issues/i.test(issueResult.stderr)) return unavailable(failureReason(issueResult));
  } else {
    const issuesJson = parseJson(issueResult);
    if (!Array.isArray(issuesJson)) return unavailable(REASONS.invalid);
    issues = parseIssues(issuesJson);
  }
  return { available: true, repo, prs: parsePrs(prsJson), issues, fetchedAt };
}

export interface GithubTarget {
  id: string;
  path: string;
}

export interface GithubCache {
  get(target: GithubTarget, refresh?: boolean): Promise<GithubProjectSnapshot>;
  /** Descarta o cache e as consultas em voo do projeto (ex.: depois de criar um PR). */
  invalidate(id: string): void;
}

export interface GithubCacheOptions {
  runGh: RunGh;
  ttlMs?: number;
  now?: () => number;
}

/** Cache em memória por projeto: TTL de 30 s, deduplicação de consultas em voo e `refresh` que ignora o cache. */
export function createGithubCache({ runGh: run, ttlMs = 30_000, now = Date.now }: GithubCacheOptions): GithubCache {
  const cached = new Map<string, { path: string; at: number; value: GithubProjectSnapshot }>();
  const inFlight = new Map<string, { path: string; promise: Promise<GithubProjectSnapshot> }>();
  return {
    get({ id, path }, refresh = false) {
      const hit = cached.get(id);
      if (!refresh && hit && hit.path === path && now() - hit.at < ttlMs) return Promise.resolve(hit.value);
      const pending = inFlight.get(id);
      if (pending?.path === path) return pending.promise;
      const entry = { path, promise: undefined as unknown as Promise<GithubProjectSnapshot> };
      entry.promise = fetchGithubProject(path, run, () => new Date(now())).then(value => {
        // Se o projeto foi invalidado durante a consulta, o resultado é antigo demais para o cache.
        if (inFlight.get(id) === entry) cached.set(id, { path, at: now(), value });
        return value;
      });
      inFlight.set(id, entry);
      const settle = () => { if (inFlight.get(id) === entry) inFlight.delete(id); };
      void entry.promise.then(settle, settle);
      return entry.promise;
    },
    invalidate(id) {
      cached.delete(id);
      inFlight.delete(id);
    },
  };
}

export type CreatePrResult = { ok: true; url: string } | { ok: false; error: string };

const MAX_TITLE = 120;
const MAX_BODY = 20_000;

/** Valida os campos digitados pelo usuário; devolve valores normalizados ou a mensagem de erro (sem rodar nenhum processo). */
export function validatePrFields(input: { title: unknown; body?: unknown; draft?: unknown }):
  { ok: true; title: string; body: string; draft: boolean } | { ok: false; error: string } {
  const title = typeof input.title === 'string' ? input.title.trim() : '';
  if (!title || title.length > MAX_TITLE) return { ok: false, error: `O título do pull request precisa ter entre 1 e ${MAX_TITLE} caracteres.` };
  if (!safeCliText(title)) return { ok: false, error: 'O título do pull request não pode começar com "-" nem ter quebras de linha.' };
  const body = input.body === undefined ? '' : input.body;
  if (typeof body !== 'string' || body.length > MAX_BODY || body.includes('\0')) {
    return { ok: false, error: `A descrição do pull request pode ter até ${MAX_BODY.toLocaleString('pt-BR')} caracteres.` };
  }
  const draft = input.draft === undefined ? false : input.draft;
  if (typeof draft !== 'boolean') return { ok: false, error: 'A opção de rascunho precisa ser verdadeira ou falsa.' };
  return { ok: true, title, body, draft };
}

/** Tira credenciais (de URLs, tokens do GitHub e cabeçalhos Authorization) e limita o texto de erro antes de mostrá-lo ao usuário. */
export function briefError(stderr: string): string {
  const line = stderr.split(/\r?\n/).map(item => item.trim()).filter(Boolean).at(-1) ?? '';
  return line.replace(/\/\/[^/@\s]+@/g, '//***@')
    .replace(/\b(?:gh[pousr]_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{16,})\b/g, '***')
    .replace(/\b(authorization\s*:\s*)(?:(?:bearer|token|basic)\s+)?\S+/gi, '$1***')
    .slice(0, 300);
}

const PR_URL = /^https:\/\/github\.com\/\S+\/pull\/\d+$/i;

export interface CreateGithubPrOptions {
  projectPath: string;
  worktreePath?: string | null;
  branch?: string | null;
  targetBranch: string | null | undefined;
  title: string;
  body: string;
  draft: boolean;
  runGit: RunGit;
  runGh: RunGh;
  /** Chamado só depois de o PR ser criado (ex.: invalidar o cache do projeto). */
  onCreated?: () => void;
}

/**
 * Abre um pull request a partir do ramo isolado: valida tudo, envia o ramo (`git push -u origin`) e só então chama o `gh`.
 * O corpo do PR vai pelo stdin (`--body-file -`); título e ramos são validados antes de virarem argumentos.
 */
export async function createGithubPr(options: CreateGithubPrOptions): Promise<CreatePrResult> {
  const { projectPath, worktreePath, branch, targetBranch, runGit, runGh: run, onCreated } = options;
  const fields = validatePrFields(options);
  if (!fields.ok) return fields;
  if (!targetBranch || targetBranch === 'HEAD' || !safeGitRef(targetBranch)) {
    return { ok: false, error: 'O projeto principal está sem ramo de destino válido (HEAD destacado?). Volte para um ramo antes de abrir o pull request.' };
  }
  let url = '';
  const result = await withVerifiedWorktree({ projectPath, worktreePath, branch, runGit }, async (cwd, head) => {
    if (targetBranch === head) return { ok: false, error: 'O ramo de destino é o mesmo do ramo isolado.' };
    const status = await runGit(cwd, ['status', '--porcelain']).catch(() => null);
    if (!status || status.code !== 0) return { ok: false, error: 'Não consegui verificar o ramo isolado.' };
    if (status.stdout.trim()) {
      return { ok: false, error: 'O ramo isolado ainda tem alterações sem commit. Peça para a IA fazer o commit antes de abrir o pull request.' };
    }
    const push = await runGit(cwd, ['push', '-u', 'origin', head]).catch(() => null);
    if (!push || push.code !== 0) {
      const detail = push ? briefError(push.stderr) : '';
      return { ok: false, error: `Não consegui enviar o ramo para o GitHub (git push).${detail ? ` ${detail}` : ''}` };
    }
    const args = ['pr', 'create', '--head', head, '--base', targetBranch, '--title', fields.title, '--body-file', '-', ...(fields.draft ? ['--draft'] : [])];
    const created = await run(cwd, args, fields.body).catch(() => null);
    if (!created || created.missing) {
      return { ok: false, error: 'O ramo foi enviado, mas o GitHub CLI (gh) não está disponível para abrir o pull request. Rode "gh auth login" e tente de novo.' };
    }
    if (created.code !== 0) {
      const detail = briefError(created.stderr);
      return { ok: false, error: `O ramo foi enviado, mas o GitHub recusou abrir o pull request.${detail ? ` ${detail}` : ''}` };
    }
    const found = created.stdout.split(/\r?\n/).map(line => line.trim()).filter(line => PR_URL.test(line)).at(-1);
    if (!found) return { ok: false, error: 'O pull request pode ter sido criado, mas não recebi o endereço dele. Confira no GitHub.' };
    url = found;
    return { ok: true, message: 'Pull request criado.' };
  });
  if (!result.ok) return { ok: false, error: result.error };
  onCreated?.();
  return { ok: true, url };
}
