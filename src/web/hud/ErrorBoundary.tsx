import { Component, Fragment, type ErrorInfo, type ReactNode } from 'react';

interface ErrorBoundaryProps { name: string; onReset?: () => void; children: ReactNode }
interface ErrorBoundaryState { failed: boolean; attempt: number }

/** Impede que um erro de renderização desmonte toda a HUD (tela branca): mostra um aviso em português com saída. */
export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { failed: false, attempt: 0 };

  static getDerivedStateFromError(): Partial<ErrorBoundaryState> {
    return { failed: true };
  }

  componentDidCatch(error: unknown, info: ErrorInfo): void {
    console.error(`CodeCraft: erro no painel "${this.props.name}"`, error, info.componentStack);
  }

  reset = (): void => {
    this.props.onReset?.();
    // Um novo "attempt" remonta os filhos do zero, descartando o estado que causou a falha.
    this.setState(({ attempt }) => ({ failed: false, attempt: attempt + 1 }));
  };

  render(): ReactNode {
    if (!this.state.failed) return <Fragment key={this.state.attempt}>{this.props.children}</Fragment>;
    return (
      <section className="panel error-boundary" role="alert">
        <h2>Algo deu errado neste painel</h2>
        <p>O painel “{this.props.name}” encontrou um problema, mas o resto do CodeCraft continua funcionando.</p>
        <button type="button" className="btn-primary" onClick={this.reset}>Recarregar painel</button>
      </section>
    );
  }
}
