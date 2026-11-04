import { Component, type ErrorInfo, type ReactNode } from "react";
import { Icon } from "./Icon";

interface Props {
  children: ReactNode;
}

interface State {
  error: Error | null;
}

/**
 * Evita la "pantalla en blanco" si un componente falla en tiempo de ejecución.
 * El error se muestra con la opción de recargar; no se envía a ningún servidor.
 */
export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    // Único registro local: consola del WebView, sin telemetría.
    console.error("Drako Desk · error de interfaz", error, info.componentStack);
  }

  render(): ReactNode {
    if (!this.state.error) return this.props.children;

    return (
      <div className="error-screen">
        <div className="error-card">
          <div className="error-icon">
            <Icon name="alert" size={24} />
          </div>
          <h1 className="error-title">Algo se rompió en la interfaz</h1>
          <p className="error-text">
            Drako encontró un error inesperado. Tus datos locales siguen intactos en tu equipo.
          </p>
          <pre className="error-detail selectable">{this.state.error.message}</pre>
          <button type="button" className="btn btn-primary btn-md" onClick={() => window.location.reload()}>
            Recargar Drako
          </button>
        </div>
      </div>
    );
  }
}
