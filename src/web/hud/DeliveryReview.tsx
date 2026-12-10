import { memo, useCallback, useDeferredValue, useEffect, useId, useMemo, useRef, useState } from 'react';
import type { DeliveryFileView } from '../../shared/types';
import {
  buildReviewEntries, DIFF_TRUNCATED_NOTICE, filterFilesByName, MIN_SEARCH_LENGTH, parseUnifiedDiff, searchDiff, splitHighlight, validDiffSearch,
  type ReviewEntry,
} from '../deliveryView';

interface DeliveryReviewProps {
  files: DeliveryFileView[];
  diffText: string;
  diffTruncated: boolean;
  /** Dentro da Fila de Decisões (janela estreita): as colunas ficam empilhadas. */
  inline?: boolean;
}

const lineCount = (count: number) => `${count} ${count === 1 ? 'linha' : 'linhas'}`;

function Highlighted({ text, query }: { text: string; query: string }) {
  if (!query) return <>{text}</>;
  return <>{splitHighlight(text, query).map((part, index) => part.match ? <mark key={index}>{part.text}</mark> : part.text)}</>;
}

function FileStats({ entry }: { entry: ReviewEntry }) {
  return entry.untracked
    ? <span className="delivery-stat" data-kind="new">novo</span>
    : <span className="delivery-stat"><span data-kind="added">+{entry.added}</span> <span data-kind="removed">−{entry.removed}</span></span>;
}

function FileBadges({ entry }: { entry: ReviewEntry }) {
  return <>
    {entry.untracked && <span className="delivery-badge" data-badge="new" title="Arquivo novo, ainda fora de qualquer commit">NOVO</span>}
    {entry.sensitive && <span className="delivery-badge" data-badge="sensitive" title="Arquivo sensível: revise com atenção" role="img" aria-label="Arquivo sensível">⚠</span>}
  </>;
}

function FileBody({ entry, diffTruncated, query }: { entry: ReviewEntry; diffTruncated: boolean; query: string }) {
  const { diff } = entry;
  if (entry.untracked) {
    return <p className="delivery-file-note">Arquivo novo, ainda fora de qualquer commit do ramo. O conteúdo não aparece no diff.</p>;
  }
  if (!diff) {
    return <p className="delivery-file-note">{diffTruncated
      ? 'O diff foi cortado antes deste arquivo, então não há linhas para mostrar.'
      : 'Não há diferenças de texto para mostrar neste arquivo.'}</p>;
  }
  if (diff.binary) return <p className="delivery-file-note">Arquivo binário: o conteúdo não é exibido.</p>;
  if (diff.hunks.length === 0) {
    return <p className="delivery-file-note">{diff.renamed ? 'Arquivo renomeado, sem mudanças de conteúdo.' : 'Sem mudanças de conteúdo.'}</p>;
  }
  return <div className="delivery-diff-lines" role="group" aria-label={`Diferenças em ${entry.path}`}>
    {diff.hunks.map((hunk, hunkIndex) => hunk.lines.map((line, index) => (
      <div key={`${hunkIndex}-${index}`} className="diff-line" data-type={line.type}>
        <span className="diff-no" aria-hidden="true">{line.oldNo ?? ''}</span>
        <span className="diff-no" aria-hidden="true">{line.newNo ?? ''}</span>
        <span className="diff-code">{line.type === 'header' || !query ? line.text : <Highlighted text={line.text} query={query} />}{'\n'}</span>
      </div>
    )))}
  </div>;
}

interface FileCardProps {
  id: string;
  entry: ReviewEntry;
  open: boolean;
  /** Consulta já validada; vazia nos arquivos recolhidos, que não precisam redesenhar a cada tecla. */
  query: string;
  matches: number;
  diffTruncated: boolean;
  onToggle: (path: string) => void;
}

const FileCard = memo(function FileCard({ id, entry, open, query, matches, diffTruncated, onToggle }: FileCardProps) {
  const { diff } = entry;
  const bodyId = `${id}-body`;
  return <article id={id} className="delivery-file-card" data-open={open} tabIndex={-1}>
    <h4 className="delivery-file-head">
      <button type="button" aria-expanded={open} aria-controls={bodyId} onClick={() => onToggle(entry.path)}>
        <span className="delivery-chevron" aria-hidden="true">{open ? '▾' : '▸'}</span>
        <code>{diff?.renamed && diff.oldPath ? `${diff.oldPath} → ${entry.path}` : entry.path}</code>
      </button>
      <FileBadges entry={entry} />
      {diff?.isNew && !entry.untracked && <span className="delivery-badge" data-badge="info">Criado</span>}
      {diff?.isDeleted && <span className="delivery-badge" data-badge="info">Removido</span>}
      {diff?.renamed && <span className="delivery-badge" data-badge="info">Renomeado</span>}
      {diff?.binary && <span className="delivery-badge" data-badge="info">Binário</span>}
      <FileStats entry={entry} />
      {matches > 0 && <span className="delivery-matches">{lineCount(matches)} com a busca</span>}
    </h4>
    {open ? <div id={bodyId}><FileBody entry={entry} diffTruncated={diffTruncated} query={query} /></div>
      : <p className="delivery-file-note" id={bodyId}>Recolhido. Clique no nome do arquivo para ver as alterações.</p>}
  </article>;
});

/** Revisão do código: lista de arquivos à esquerda e visualizador do diff à direita, com filtro por nome e busca no diff. */
export function DeliveryReview({ files, diffText, diffTruncated, inline = false }: DeliveryReviewProps) {
  const baseId = useId();
  const pane = useRef<HTMLDivElement>(null);
  const [nameFilter, setNameFilter] = useState('');
  const [search, setSearch] = useState('');
  const [overrides, setOverrides] = useState<Record<string, boolean>>({});
  const [focusPath, setFocusPath] = useState<string | null>(null);
  // O diff (até 200 KB) é lido uma vez; digitar na busca ou no filtro não o interpreta de novo.
  const diffFiles = useMemo(() => parseUnifiedDiff(diffText), [diffText]);
  const entries = useMemo(() => buildReviewEntries(files, diffFiles), [files, diffFiles]);
  const ids = useMemo(() => new Map(entries.map((entry, index) => [entry.path, `${baseId}-file-${index}`])), [entries, baseId]);
  const visible = useMemo(() => filterFilesByName(entries, nameFilter), [entries, nameFilter]);
  const deferredSearch = useDeferredValue(search);
  const query = validDiffSearch(deferredSearch);
  const found = useMemo(() => searchDiff(diffFiles, query), [diffFiles, query]);
  const isOpen = useCallback((entry: ReviewEntry) => overrides[entry.path] ?? !entry.collapsed, [overrides]);
  const allOpen = entries.length > 0 && entries.every(isOpen);

  const toggle = useCallback((path: string) => {
    setOverrides(current => {
      const entry = entries.find(item => item.path === path);
      return entry ? { ...current, [path]: !(current[path] ?? !entry.collapsed) } : current;
    });
  }, [entries]);

  useEffect(() => {
    if (!focusPath) return;
    const target = ids.get(focusPath);
    const element = target ? document.getElementById(target) : null;
    const container = pane.current;
    if (element && container) {
      container.scrollTop += element.getBoundingClientRect().top - container.getBoundingClientRect().top;
      element.focus({ preventScroll: true });
    }
    setFocusPath(null);
  }, [focusPath, ids]);

  if (entries.length === 0) {
    return <>
      {diffTruncated && <p className="delivery-notice" role="note">{DIFF_TRUNCATED_NOTICE}</p>}
      <p>{diffText ? 'Nenhum arquivo reconhecido no diff.' : 'Nenhuma diferença disponível.'}</p>
    </>;
  }

  const goTo = (path: string) => {
    setOverrides(current => ({ ...current, [path]: true }));
    setFocusPath(path);
  };
  const searching = search.trim().length > 0;

  return <div className="delivery-review-wrap">
    {diffTruncated && <p className="delivery-notice" role="note">{DIFF_TRUNCATED_NOTICE}</p>}
    <div className="delivery-review" data-inline={inline}>
      <nav className="delivery-sidebar" aria-label="Arquivos alterados">
        <input type="search" className="delivery-filter" placeholder="Filtrar arquivos" aria-label="Filtrar arquivos pelo nome"
          value={nameFilter} onChange={(event) => setNameFilter(event.target.value)} />
        <p className="delivery-count" role="status">{visible.length === entries.length
          ? `${entries.length} ${entries.length === 1 ? 'arquivo' : 'arquivos'}`
          : `${visible.length} de ${entries.length} arquivos`}</p>
        {visible.length ? <ul className="delivery-file-list">{visible.map((entry) => (
          <li key={entry.path}>
            <button type="button" className="delivery-file-item" onClick={() => goTo(entry.path)}>
              <code className="delivery-file-path">{entry.path}</code>
              <span className="delivery-file-meta"><FileBadges entry={entry} /><FileStats entry={entry} /></span>
            </button>
          </li>
        ))}</ul> : <p className="delivery-file-note">Nenhum arquivo corresponde ao filtro.</p>}
      </nav>
      <div className="delivery-viewer">
        <div className="delivery-toolbar">
          <input type="search" className="delivery-filter" placeholder="Buscar no diff" aria-label="Buscar texto dentro do diff"
            value={search} onChange={(event) => setSearch(event.target.value)} />
          <button type="button" className="btn-secondary" onClick={() => setOverrides(Object.fromEntries(entries.map(({ path }) => [path, !allOpen])))}>
            {allOpen ? 'Recolher todos' : 'Expandir todos'}
          </button>
        </div>
        <p className="delivery-count" role="status">{!searching ? '' : !query
          ? `Digite ao menos ${MIN_SEARCH_LENGTH} caracteres para buscar.`
          : found.total === 0 ? 'Nada encontrado no diff.'
            : `${lineCount(found.total)} encontradas em ${found.byPath.size} ${found.byPath.size === 1 ? 'arquivo' : 'arquivos'}. O destaque aparece nos arquivos abertos.`}</p>
        <div ref={pane} className="delivery-diff-pane" tabIndex={0} aria-label="Diferenças no código">
          {visible.length ? visible.map((entry) => {
            const open = isOpen(entry);
            return <FileCard key={entry.path} id={ids.get(entry.path) ?? entry.path} entry={entry} open={open}
              query={open ? query : ''} matches={found.byPath.get(entry.path) ?? 0} diffTruncated={diffTruncated} onToggle={toggle} />;
          }) : <p className="delivery-file-note">Nenhum arquivo corresponde ao filtro.</p>}
        </div>
      </div>
    </div>
  </div>;
}
