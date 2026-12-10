import { describe, expect, it } from 'vitest';
import {
  buildReviewEntries, countFileMatches, deliveryAdjustmentDraft, deliveryCategoryLabels, deliveryCheckLabels, deliveryDiffLines,
  deliveryImageUrl, deliveryMergeBody, deliveryStrategyLabels, deliveryTrustLabels, deliveryWorktreeHref, filterFilesByName, isLockfile,
  mergeConfirmationText, mergeStrategyNote, parseUnifiedDiff, searchDiff, splitHighlight,
} from './deliveryView';

describe('Boletim de entrega', () => {
  it('traduz categorias, verificações e níveis de confiança', () => {
    expect(deliveryCategoryLabels).toEqual({
      visual: 'Telas e visual', servidor: 'Servidor e regras', dados: 'Dados e banco',
      seguranca: 'Configuração e segurança', testes: 'Testes', documentacao: 'Documentação', outros: 'Outros',
    });
    expect(deliveryCheckLabels).toEqual({ passou: '✓ Passou', falhou: '✕ Falhou', rodando: '◉ Rodando' });
    expect(deliveryTrustLabels).toEqual({ verde: 'Verde', amarelo: 'Amarelo', vermelho: 'Vermelho' });
  });

  it('distingue cabeçalhos de linhas parecidas dentro de um trecho do diff', () => {
    const lines = [
      'diff --git a/config b/config', '--- a/config', '+++ b/config', '@@ -1,2 +1,2 @@',
      '--- removida', '+++ adicionada', ' contexto', 'diff --git a/outro b/outro', '+++ b/outro',
    ];
    expect(deliveryDiffLines(`${lines.join('\n')}\n`)).toEqual([
      'file', 'file', 'file', 'hunk', 'removed', 'added', 'context', 'file', 'file',
    ].map((kind, index) => ({ line: lines[index], kind })));
  });

  it('codifica os dois parâmetros da imagem', () => {
    expect(deliveryImageUrl('id/?#', 'docs/versão 1&2.png')).toBe(
      '/api/delivery/image?id=id%2F%3F%23&file=docs%2Fvers%C3%A3o%201%262.png',
    );
  });

  it('nomeia o ramo de destino ou explica quando ele é desconhecido', () => {
    expect(mergeConfirmationText('release/atual')).toBe('As alterações desta entrega entrarão no ramo release/atual do projeto principal.');
    expect(mergeConfirmationText(null)).toBe('Não foi possível identificar o ramo de destino do projeto principal.');
  });

  it('preenche o rascunho sem apagar texto nem repetir o prefixo', () => {
    expect(deliveryAdjustmentDraft('')).toBe('Ajustes pedidos após revisão da entrega:\n- ');
    const draft = deliveryAdjustmentDraft('Revisar as datas.');
    expect(draft).toBe('Ajustes pedidos após revisão da entrega:\n- Revisar as datas.');
    expect(deliveryAdjustmentDraft(draft)).toBe(draft);
    expect(deliveryAdjustmentDraft('a'.repeat(20000))).toHaveLength(20000);
  });
});

const TWO_FILES = [
  'diff --git a/src/a.ts b/src/a.ts',
  'index 1111111..2222222 100644',
  '--- a/src/a.ts',
  '+++ b/src/a.ts',
  '@@ -3,3 +3,4 @@ function a()',
  ' contexto',
  '-antigo',
  '+novo um',
  '+novo dois',
  ' fim',
  '@@ -20 +21 @@',
  '--- comentário SQL removido',
  '+++ linha somada',
  'diff --git a/docs/b.md b/docs/b.md',
  '--- a/docs/b.md',
  '+++ b/docs/b.md',
  '@@ -1 +1 @@',
  '-velho',
  '\\ No newline at end of file',
  '+Novo',
  '',
].join('\n');

describe('parseUnifiedDiff', () => {
  it('divide por arquivo, conta + e − e numera as linhas antigas e novas', () => {
    const [a, b] = parseUnifiedDiff(TWO_FILES);
    expect(parseUnifiedDiff(TWO_FILES)).toHaveLength(2);
    expect([a.path, a.added, a.removed, a.collapsed, a.hunks.length]).toEqual(['src/a.ts', 3, 2, false, 2]);
    expect(a.hunks[0].lines.map(({ type, oldNo, newNo }) => [type, oldNo, newNo])).toEqual([
      ['header', null, null], ['context', 3, 3], ['del', 4, null], ['add', null, 4], ['add', null, 5], ['context', 5, 6],
    ]);
    // Linhas que parecem cabeçalho ("--- ", "+++ ") dentro de um trecho são conteúdo.
    expect(a.hunks[1].lines.map(({ type, oldNo, newNo }) => [type, oldNo, newNo])).toEqual([
      ['header', null, null], ['del', 20, null], ['add', null, 21],
    ]);
    expect([b.path, b.added, b.removed]).toEqual(['docs/b.md', 1, 1]);
    expect(b.hunks[0].lines.map(({ type }) => type)).toEqual(['header', 'del', 'note', 'add']);
    expect(b.hunks[0].lines[2]).toMatchObject({ oldNo: null, newNo: null, text: '\\ No newline at end of file' });
  });

  it('recolhe lockfiles por padrão, em qualquer pasta', () => {
    const lock = ['package-lock.json', 'apps/web/pnpm-lock.yaml', 'yarn.lock', 'src/package-lock.json.ts', 'my yarn.lock'];
    const diff = lock.map(path => `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -1 +1 @@\n-a\n+b\n`).join('');
    expect(parseUnifiedDiff(diff).map(({ path, collapsed }) => [path, collapsed])).toEqual([
      ['package-lock.json', true], ['apps/web/pnpm-lock.yaml', true], ['yarn.lock', true],
      ['src/package-lock.json.ts', false], ['my yarn.lock', false],
    ]);
    expect(isLockfile('a/b/yarn.lock')).toBe(true);
    expect(isLockfile('yarn.lock.bak')).toBe(false);
  });

  it('entende renomeação (com e sem alterações), arquivo novo e removido', () => {
    const diff = [
      'diff --git a/old name.ts b/new name.ts', 'similarity index 90%', 'rename from old name.ts', 'rename to new name.ts',
      'index 1..2 100644', '--- a/old name.ts', '+++ b/new name.ts', '@@ -1 +1 @@', '-x', '+y',
      'diff --git a/pasta/a.ts b/pasta/b.ts', 'similarity index 100%', 'rename from pasta/a.ts', 'rename to pasta/b.ts',
      'diff --git a/novo.ts b/novo.ts', 'new file mode 100644', '--- /dev/null', '+++ b/novo.ts', '@@ -0,0 +1 @@', '+tudo',
      'diff --git a/sumiu.ts b/sumiu.ts', 'deleted file mode 100644', '--- a/sumiu.ts', '+++ /dev/null', '@@ -1 +0,0 @@', '-tchau',
    ].join('\n');
    const [renamedEdit, renamedOnly, created, removed] = parseUnifiedDiff(diff);
    expect(renamedEdit).toMatchObject({ path: 'new name.ts', oldPath: 'old name.ts', renamed: true, added: 1, removed: 1 });
    expect(renamedOnly).toMatchObject({ path: 'pasta/b.ts', oldPath: 'pasta/a.ts', renamed: true, hunks: [] });
    expect(created).toMatchObject({ path: 'novo.ts', isNew: true, added: 1, removed: 0 });
    expect(created.hunks[0].lines[1]).toMatchObject({ type: 'add', newNo: 1 });
    expect(removed).toMatchObject({ path: 'sumiu.ts', isDeleted: true, added: 0, removed: 1 });
  });

  it('lê caminhos com espaços e com aspas do Git', () => {
    const diff = [
      'diff --git a/minha pasta/arquivo b.txt b/minha pasta/arquivo b.txt', '--- a/minha pasta/arquivo b.txt\t', '+++ b/minha pasta/arquivo b.txt\t', '@@ -1 +1 @@', '-a', '+b',
      'diff --git "a/caf\\303\\251.txt" "b/caf\\303\\251.txt"', 'index 1..2 100644', '--- "a/caf\\303\\251.txt"', '+++ "b/caf\\303\\251.txt"', '@@ -1 +1 @@', '-c', '+d',
    ].join('\n');
    expect(parseUnifiedDiff(diff).map(({ path }) => path)).toEqual(['minha pasta/arquivo b.txt', 'café.txt']);
  });

  it('marca arquivos binários sem trechos', () => {
    const diff = 'diff --git a/logo.png b/logo.png\nindex 1..2 100644\nBinary files a/logo.png and b/logo.png differ\ndiff --git a/z.ts b/z.ts\n--- a/z.ts\n+++ b/z.ts\n@@ -1 +1 @@\n-a\n+b\n';
    const [png, ts] = parseUnifiedDiff(diff);
    expect(png).toMatchObject({ path: 'logo.png', binary: true, hunks: [], added: 0, removed: 0 });
    expect(ts).toMatchObject({ path: 'z.ts', binary: false, added: 1 });
  });

  it('aceita o último arquivo cortado pelo limite, até no meio do cabeçalho ou da linha', () => {
    const cut = (text: string) => parseUnifiedDiff(text);
    expect(cut(TWO_FILES.slice(0, TWO_FILES.indexOf('-velho') + 3)).at(-1)).toMatchObject({ path: 'docs/b.md', added: 0, removed: 1 });
    expect(cut(`${TWO_FILES}diff --git a/cortado`).at(-1)).toMatchObject({ path: 'cortado', hunks: [] });
    expect(cut(`${TWO_FILES}diff --git a/x.ts b/x.ts\n--- a/x.ts\n+++ b/x.t`).at(-1)?.hunks).toEqual([]);
    expect(cut(TWO_FILES.slice(0, 40))).toHaveLength(1);
  });

  it('devolve lista vazia para texto vazio ou sem cabeçalhos de arquivo', () => {
    expect(parseUnifiedDiff('')).toEqual([]);
    expect(parseUnifiedDiff('texto solto\nsem diff\n')).toEqual([]);
  });

  it('lê diffs com fim de linha do Windows sem sujar os caminhos', () => {
    const [file] = parseUnifiedDiff('diff --git a/x.ts b/x.ts\r\n--- a/x.ts\r\n+++ b/x.ts\r\n@@ -1 +1 @@\r\n-a\r\n+b\r\n');
    expect(file.path).toBe('x.ts');
    expect(file.added).toBe(1);
  });
});

describe('filtro e busca no diff', () => {
  const files = parseUnifiedDiff(TWO_FILES);

  it('filtra arquivos pelo nome, sem diferenciar maiúsculas', () => {
    expect(filterFilesByName(files, 'DOCS').map(({ path }) => path)).toEqual(['docs/b.md']);
    expect(filterFilesByName(files, '  ').map(({ path }) => path)).toEqual(['src/a.ts', 'docs/b.md']);
    expect(filterFilesByName(files, 'zzz')).toEqual([]);
  });

  it('conta linhas com a busca, sem diferenciar maiúsculas e ignorando cabeçalhos de trecho', () => {
    expect(countFileMatches(files[0], 'NOVO')).toBe(2);
    expect(countFileMatches(files[0], 'function')).toBe(0);
    expect(searchDiff(files, 'novo')).toEqual({ total: 3, byPath: new Map([['src/a.ts', 2], ['docs/b.md', 1]]) });
    expect(searchDiff(files, 'n').total).toBe(0);
    expect(searchDiff(files, '').byPath.size).toBe(0);
  });

  it('divide a linha para destacar todas as ocorrências', () => {
    expect(splitHighlight('+Novo novo NOVO', 'novo')).toEqual([
      { text: '+', match: false }, { text: 'Novo', match: true }, { text: ' ', match: false },
      { text: 'novo', match: true }, { text: ' ', match: false }, { text: 'NOVO', match: true },
    ]);
    expect(splitHighlight('sem nada', 'xyz')).toEqual([{ text: 'sem nada', match: false }]);
    expect(splitHighlight('abc', 'a')).toEqual([{ text: 'abc', match: false }]);
  });
});

describe('entradas de revisão', () => {
  const diffFiles = parseUnifiedDiff(TWO_FILES);
  const base = { category: 'outros' as const, isImage: false };

  it('une a lista do boletim ao diff, mostra arquivos novos sem diff e acrescenta o que só existe no diff', () => {
    const entries = buildReviewEntries([
      { ...base, path: 'src/a.ts', added: 3, removed: 2, sensitive: false },
      { ...base, path: '.env.local', added: 0, removed: 0, sensitive: true, untracked: true },
      { ...base, path: 'package-lock.json', added: 9, removed: 9, sensitive: false },
    ], diffFiles);
    expect(entries.map(({ path, untracked, sensitive, collapsed, diff }) => [path, untracked, sensitive, collapsed, diff?.path ?? null])).toEqual([
      ['src/a.ts', false, false, false, 'src/a.ts'],
      ['.env.local', true, true, false, null],
      ['package-lock.json', false, false, true, null],
      ['docs/b.md', false, false, false, 'docs/b.md'],
    ]);
  });
});

describe('controles de entrega', () => {
  it('omite a mensagem em branco e limita a 500 caracteres', () => {
    expect(deliveryMergeBody({ threadId: 't', strategy: 'merge', cleanupWorktree: true, commitMessage: '   \n ' }))
      .toEqual({ threadId: 't', strategy: 'merge', cleanupWorktree: true });
    expect(deliveryMergeBody({ threadId: 't', strategy: 'squash', cleanupWorktree: false, commitMessage: '  Ajusta o resumo  ' }))
      .toEqual({ threadId: 't', strategy: 'squash', cleanupWorktree: false, commitMessage: 'Ajusta o resumo' });
    expect(deliveryMergeBody({ threadId: 't', strategy: 'merge', cleanupWorktree: true, commitMessage: 'x'.repeat(900) }).commitMessage).toHaveLength(500);
    expect(deliveryStrategyLabels).toEqual({ merge: 'Merge completo (--no-ff)', squash: 'Squash em 1 commit' });
  });

  it('gera o link do VS Code só quando há worktree', () => {
    expect(deliveryWorktreeHref('C:\\ProjetosExemplo\\app-wt')).toBe('vscode://file/C:/ProjetosExemplo/app-wt');
    expect(deliveryWorktreeHref(null)).toBeNull();
    expect(deliveryWorktreeHref(undefined)).toBeNull();
    expect(deliveryWorktreeHref('')).toBeNull();
  });

  it('explica o que o Git fará com a estratégia e a limpeza', () => {
    expect(mergeStrategyNote('squash', true)).toBe('Todas as alterações serão reunidas em 1 commit. Depois, a pasta e o ramo isolados serão removidos.');
    expect(mergeStrategyNote('merge', false)).toBe('Será criado um commit de merge, preservando o histórico do ramo. A pasta e o ramo isolados serão mantidos.');
  });
});
