import { describe, expect, it, vi } from 'vitest';
import type { DeliveryReportView } from '../shared/types';
import { createGithubPr, fetchGithubProject } from './api';
import { demoGithubPrUrl } from './demo';
import {
  ciBadge, clampPrBody, defaultPrBody, defaultPrTitle, issueMissionDraft, MAX_PR_BODY, MAX_PR_TITLE, PR_BODY_TRUNCATED_NOTICE,
  prBlockedReason, prConfirmationText, reviewBadge, validatePrBody, validatePrTitle,
} from './githubView';

const file = (path: string, added: number, removed: number, untracked?: boolean): DeliveryReportView['files'][number] =>
  ({ path, added, removed, category: 'outros', sensitive: false, isImage: false, ...(untracked && { untracked }) });

const report = (patch: Partial<DeliveryReportView> = {}): DeliveryReportView => ({
  threadId: 't1', projectId: 'p1', projectTitle: 'Projeto', title: 'Resumo de cobrança', state: 'concluido', isWorktree: true,
  branch: 'feat/cobranca', targetBranch: 'main', canMerge: true, canDiscard: true, mergeBlockedReason: null, trust: 'verde',
  trustHeadline: '', trustReasons: [], aiSummary: 'Atualizei o resumo.', totalAdded: 5, totalRemoved: 1,
  files: [file('src/a.ts', 4, 1), file('src/nova.ts', 1, 0, true)], categoryCounts: { visual: 0, servidor: 0, dados: 0, seguranca: 0, testes: 0, documentacao: 0, outros: 2 },
  checks: [
    { label: 'Testes', command: 'npm test', status: 'passou' },
    { label: 'Build', command: 'npm run build', status: 'falhou', superseded: true },
    { label: 'Tipos', command: 'npm run typecheck', status: 'rodando' },
  ],
  images: [], commits: [], diffText: '', diffTruncated: false, uncommittedCount: 0, ...patch,
});

describe('corpo padrão do Pull Request', () => {
  it('reúne resumo, arquivos com +/− (marcando os novos) e verificações com status', () => {
    const body = defaultPrBody(report());
    expect(body).toContain('## Resumo\n\nAtualizei o resumo.');
    expect(body).toContain('## Arquivos alterados (+5/−1)');
    expect(body).toContain('- `src/a.ts` (+4/−1)\n');
    expect(body).toContain('- `src/nova.ts` (+1/−0) — novo');
    expect(body).not.toContain('`src/a.ts` (+4/−1) — novo');
    expect(body).toContain('- ✅ Passou — Testes (`npm test`)');
    expect(body).toContain('- ❌ Falhou — Build (`npm run build`) — falha antiga, superada por uma execução mais recente');
    expect(body).toContain('- ⏳ Rodando — Tipos (`npm run typecheck`)');
    expect(body.length).toBeLessThanOrEqual(MAX_PR_BODY);
    expect(validatePrBody(body)).toBeNull();
  });

  it('explica quando não há resumo, arquivos nem verificações', () => {
    const body = defaultPrBody(report({ aiSummary: '  ', files: [], checks: [] }));
    expect(body).toContain('Nenhum resumo registrado nesta entrega.');
    expect(body).toContain('Nenhum arquivo alterado.');
    expect(body).toContain('Nenhuma verificação automática registrada.');
  });

  it('não deixa um caminho com crase quebrar o Markdown', () => {
    expect(defaultPrBody(report({ files: [file('a`b.ts', 1, 0)] }))).toContain("- `a'b.ts` (+1/−0)");
  });

  it('corta em 20000 caracteres, no fim de uma linha, com aviso e sem partir emojis', () => {
    const files = Array.from({ length: 2000 }, (_, index) => file(`src/pasta/arquivo-${index}.ts`, index, 0));
    const body = defaultPrBody(report({ files, aiSummary: 'Resumo longo. '.repeat(100) }));
    expect(body.length).toBeLessThanOrEqual(MAX_PR_BODY);
    expect(body.endsWith(PR_BODY_TRUNCATED_NOTICE)).toBe(true);
    const beforeNotice = body.slice(0, body.length - PR_BODY_TRUNCATED_NOTICE.length - 2);
    expect(beforeNotice.endsWith('\n')).toBe(false);
    expect(beforeNotice.split('\n').pop()).toMatch(/^- `src\/pasta\/arquivo-\d+\.ts` \(\+\d+\/−0\)$/);

    // O corte cai exatamente entre as duas metades do 1º emoji.
    const cut = MAX_PR_BODY - PR_BODY_TRUNCATED_NOTICE.length - 2;
    const emoji = clampPrBody(`${'a'.repeat(cut - 1)}😀😀😀${'b'.repeat(MAX_PR_BODY)}`);
    expect(emoji.length).toBeLessThanOrEqual(MAX_PR_BODY);
    expect(emoji.startsWith('a'.repeat(cut - 1))).toBe(true);
    expect(emoji.endsWith(PR_BODY_TRUNCATED_NOTICE)).toBe(true);
    expect(emoji).not.toMatch(/[\ud800-\udbff](?![\udc00-\udfff])/);
  });

  it('mantém intacto um corpo que já cabe no limite', () => {
    const exact = 'x'.repeat(MAX_PR_BODY);
    expect(clampPrBody(exact)).toBe(exact);
  });
});

describe('título do Pull Request', () => {
  it('usa o título da missão em uma linha, sem "-" inicial e com até 120 caracteres', () => {
    expect(defaultPrTitle('  Resumo\n  de   cobrança  ')).toBe('Resumo de cobrança');
    expect(defaultPrTitle('--- corrige o total')).toBe('corrige o total');
    const long = defaultPrTitle('palavra '.repeat(40));
    expect(long.length).toBeLessThanOrEqual(MAX_PR_TITLE);
    expect(long).toBe(long.trim());
    expect(defaultPrTitle('😀'.repeat(100)).length).toBeLessThanOrEqual(MAX_PR_TITLE);
    expect(defaultPrTitle('  \n -- ')).toBe('Entrega do CodeCraft');
    for (const input of ['--x', 'a\nb', 'x'.repeat(300), '', '- - -']) expect(validatePrTitle(defaultPrTitle(input))).toBeNull();
  });

  it('valida como o servidor: vazio, mais de 120, "-" inicial e quebra de linha', () => {
    expect(validatePrTitle('Corrige o total')).toBeNull();
    expect(validatePrTitle('  Corrige o total  ')).toBeNull();
    expect(validatePrTitle('x'.repeat(MAX_PR_TITLE))).toBeNull();
    expect(validatePrTitle('')).toBe('Informe o título do Pull Request.');
    expect(validatePrTitle('   ')).toBe('Informe o título do Pull Request.');
    expect(validatePrTitle('x'.repeat(MAX_PR_TITLE + 1))).toContain('no máximo 120');
    expect(validatePrTitle('  -Corrige')).toBe('O título não pode começar com “-”.');
    expect(validatePrTitle('Linha 1\nLinha 2')).toBe('O título não pode ter quebras de linha.');
    expect(validatePrTitle('Linha 1\r\nLinha 2')).toBe('O título não pode ter quebras de linha.');
  });

  it('valida o corpo: limite de 20000 e caractere nulo', () => {
    expect(validatePrBody('')).toBeNull();
    expect(validatePrBody('x'.repeat(MAX_PR_BODY))).toBeNull();
    expect(validatePrBody('x'.repeat(MAX_PR_BODY + 1))).toContain('no máximo 20000');
    expect(validatePrBody('a\0b')).toBe('O corpo contém um caractere inválido.');
  });
});

describe('quando o botão de Pull Request fica desabilitado', () => {
  it('libera só com ramo isolado, ramos conhecidos e nada sem commit', () => {
    expect(prBlockedReason(report())).toBeNull();
    expect(prBlockedReason(report({ isWorktree: false }))).toContain('ramo isolado');
    expect(prBlockedReason(report({ branch: null }))).toContain('ramo da entrega');
    expect(prBlockedReason(report({ targetBranch: null }))).toContain('ramo de destino');
    expect(prBlockedReason(report({ targetBranch: 'HEAD' }))).toContain('HEAD destacado');
    expect(prBlockedReason(report({ targetBranch: report().branch }))).toContain('mesmo do ramo');
    expect(prBlockedReason(report({ uncommittedCount: 1 }))).toContain('1 alteração sem commit');
    expect(prBlockedReason(report({ uncommittedCount: 3 }))).toContain('3 alterações sem commit');
  });

  it('avisa claramente que o ramo vai para o GitHub (git push) e abre o PR', () => {
    const text = prConfirmationText('feat/x', 'main', false);
    expect(text).toContain('feat/x');
    expect(text).toContain('git push');
    expect(text).toContain('abrir um Pull Request contra main');
    expect(prConfirmationText('feat/x', 'main', true)).toContain('como rascunho');
  });
});

describe('badges de CI e revisão', () => {
  it('traduz o estado do CI e guarda a cor em `tone`', () => {
    expect(ciBadge('verde')).toEqual({ label: 'CI verde', tone: 'verde' });
    expect(ciBadge('amarelo')).toEqual({ label: 'CI em andamento', tone: 'amarelo' });
    expect(ciBadge('vermelho')).toEqual({ label: 'CI falhou', tone: 'vermelho' });
    expect(ciBadge('nenhum')).toEqual({ label: 'Sem checks', tone: 'nenhum' });
    expect(ciBadge('invalido' as never)).toEqual({ label: 'Sem checks', tone: 'nenhum' });
  });

  it('mostra a decisão de revisão em português e some quando está vazia', () => {
    expect(reviewBadge('APPROVED')).toEqual({ label: 'Aprovado', tone: 'verde' });
    expect(reviewBadge('CHANGES_REQUESTED')).toEqual({ label: 'Pediu mudanças', tone: 'vermelho' });
    expect(reviewBadge('REVIEW_REQUIRED')).toEqual({ label: 'Revisão pendente', tone: 'amarelo' });
    expect(reviewBadge('')).toBeNull();
    expect(reviewBadge('OUTRA')).toBeNull();
  });
});

describe('missão a partir de uma issue', () => {
  const issue = { number: 123, title: 'Itens cancelados entram no total', url: 'https://github.com/o/r/issues/123', bodyPreview: 'Ao cancelar, o total continua somando.' };

  it('começa com "#123 Título", traz a descrição e o link', () => {
    expect(issueMissionDraft(issue)).toEqual({
      draftTitle: '#123 Itens cancelados entram no total',
      draftText: '#123 Itens cancelados entram no total\n\nAo cancelar, o total continua somando.\n\nIssue no GitHub: https://github.com/o/r/issues/123',
    });
  });

  it('avisa quando a issue não tem descrição e ignora link inseguro', () => {
    const draft = issueMissionDraft({ ...issue, bodyPreview: '  ', url: 'javascript:alert(1)' });
    expect(draft.draftText).toBe('#123 Itens cancelados entram no total\n\nSem descrição na issue.');
  });

  it('limita o título curto a 120 caracteres e mantém o texto inteiro', () => {
    const draft = issueMissionDraft({ ...issue, title: 'título '.repeat(40) });
    expect(draft.draftTitle.length).toBeLessThanOrEqual(MAX_PR_TITLE);
    expect(draft.draftText.startsWith(`#123 ${'título '.repeat(39)}título`)).toBe(true);
  });
});

describe('demonstração do GitHub', () => {
  it('responde sem rede: PRs com CI verde, amarelo e vermelho, issues e um projeto indisponível', async () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    vi.stubGlobal('location', new URL('http://127.0.0.1:4317/?demo=1'));
    try {
      const rich = await fetchGithubProject('demo-p0');
      expect(rich.available).toBe(true);
      expect(new Set(rich.prs.map(({ ci }) => ci))).toEqual(new Set(['verde', 'amarelo', 'vermelho', 'nenhum']));
      expect(rich.issues.length).toBeGreaterThan(0);
      expect(rich.prs.every(({ url }) => url.startsWith('https://github.com/exemplo/'))).toBe(true);
      expect(await fetchGithubProject('demo-p5', true)).toMatchObject({ available: false, repo: null, prs: [], issues: [] });
      expect((await fetchGithubProject('desconhecido')).available).toBe(false);
      expect(await createGithubPr({ threadId: 'demo-1-0', title: 'Título' })).toEqual({ ok: true, url: demoGithubPrUrl });
      expect(demoGithubPrUrl).toMatch(/^https:\/\/github\.com\/exemplo\//);
      expect(fetch).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('chamadas reais (fetch simulado)', () => {
  it('pede o projeto com refresh=1 só quando solicitado e envia o PR com o token', async () => {
    const calls: { url: string; init?: RequestInit }[] = [];
    const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
    vi.stubGlobal('location', new URL('http://127.0.0.1:4317/'));
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      if (url === '/api/boot') return reply({ token: 'tok' });
      if (url.startsWith('/api/github/project')) return reply({ available: true, repo: 'o/r', prs: [], issues: [], fetchedAt: '' });
      return reply({ ok: true, url: 'https://github.com/o/r/pull/9' });
    }));
    try {
      await fetchGithubProject('p 1');
      await fetchGithubProject('p 1', true);
      expect(calls.map(({ url }) => url)).toEqual(['/api/github/project?projectId=p%201', '/api/github/project?projectId=p%201&refresh=1']);
      const result = await createGithubPr({ threadId: 't1', title: 'Título', body: 'Corpo', draft: true });
      expect(result).toEqual({ ok: true, url: 'https://github.com/o/r/pull/9' });
      const post = calls.find(({ url }) => url === '/api/github/pr/create');
      expect(post?.init?.method).toBe('POST');
      expect((post?.init?.headers as Record<string, string>)['x-guarnicao-token']).toBe('tok');
      expect(JSON.parse(String(post?.init?.body))).toEqual({ threadId: 't1', title: 'Título', body: 'Corpo', draft: true });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('devolve o erro pronto do servidor em PT-BR', async () => {
    vi.stubGlobal('location', new URL('http://127.0.0.1:4317/'));
    vi.stubGlobal('fetch', vi.fn(async (url: string) => url === '/api/boot'
      ? new Response(JSON.stringify({ token: 'tok' }), { status: 200 })
      : new Response(JSON.stringify({ ok: false, error: 'O ramo tem alterações sem commit.' }), { status: 409 })));
    try {
      expect(await createGithubPr({ threadId: 't1', title: 'Título' })).toEqual({ ok: false, error: 'O ramo tem alterações sem commit.' });
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
