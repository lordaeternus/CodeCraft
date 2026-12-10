import { isValidElement, type ReactElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import { ErrorBoundary } from './ErrorBoundary';

afterEach(() => vi.restoreAllMocks());

function build(props: { onReset?: () => void } = {}) {
  const boundary = new ErrorBoundary({ name: 'Conversa', children: 'conteúdo do painel', ...props });
  const setState = vi.fn((update: unknown) => {
    const next = typeof update === 'function' ? (update as (state: typeof boundary.state) => object)(boundary.state) : update;
    boundary.state = { ...boundary.state, ...(next as object) };
  });
  boundary.setState = setState as unknown as typeof boundary.setState;
  return boundary;
}

function findButton(node: ReactNode): ReactElement<{ onClick?: () => void; children?: ReactNode }> | null {
  if (!isValidElement<{ onClick?: () => void; children?: ReactNode }>(node)) return null;
  if (node.type === 'button') return node;
  const children = node.props.children;
  for (const child of Array.isArray(children) ? children : [children]) {
    const found = findButton(child as ReactNode);
    if (found) return found;
  }
  return null;
}

it('sem erro, mostra o conteúdo normalmente', () => {
  const boundary = build();
  expect(renderToStaticMarkup(boundary.render() as ReactElement)).toBe('conteúdo do painel');
});

it('um erro de renderização vira estado de falha, sem propagar', () => {
  expect(ErrorBoundary.getDerivedStateFromError()).toEqual({ failed: true });
});

it('registra o erro no console com o nome do painel', () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  const error = new RangeError('Invalid time value');
  build().componentDidCatch(error, { componentStack: '\n  at Item' });
  expect(log).toHaveBeenCalledWith('CodeCraft: erro no painel "Conversa"', error, '\n  at Item');
});

it('na falha, mostra um painel amigável em português com o botão "Recarregar painel"', () => {
  const boundary = build();
  boundary.state = { ...boundary.state, ...ErrorBoundary.getDerivedStateFromError() };
  const html = renderToStaticMarkup(boundary.render() as ReactElement);
  expect(html).toContain('role="alert"');
  expect(html).toContain('Algo deu errado neste painel');
  expect(html).toContain('Conversa');
  expect(html).toContain('Recarregar painel');
  expect(html).not.toContain('conteúdo do painel');
});

it('"Recarregar painel" chama onReset e remonta os filhos', () => {
  const onReset = vi.fn();
  const boundary = build({ onReset });
  boundary.state = { ...boundary.state, ...ErrorBoundary.getDerivedStateFromError() };
  const button = findButton(boundary.render());
  expect(button?.props.children).toBe('Recarregar painel');
  button!.props.onClick!();
  expect(onReset).toHaveBeenCalledOnce();
  expect(boundary.state).toEqual({ failed: false, attempt: 1 });
  expect((boundary.render() as ReactElement).key).toBe('1');
  expect(renderToStaticMarkup(boundary.render() as ReactElement)).toBe('conteúdo do painel');
});

it('"Recarregar painel" funciona sem onReset', () => {
  const boundary = build();
  boundary.state = { ...boundary.state, ...ErrorBoundary.getDerivedStateFromError() };
  expect(() => boundary.reset()).not.toThrow();
  expect(boundary.state.failed).toBe(false);
});
