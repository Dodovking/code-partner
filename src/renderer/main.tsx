import { Component, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import './styles.css';

class Fehlergrenze extends Component<{ children: ReactNode }, { fehler: Error | null }> {
  state = { fehler: null as Error | null };
  static getDerivedStateFromError(fehler: Error) {
    return { fehler };
  }
  componentDidCatch(e: Error) {
    console.error('Oberflächenfehler:', e.stack ?? e.message);
  }
  render() {
    if (!this.state.fehler) return this.props.children;
    return (
      <div className="crash">
        <h2>Hier ist etwas schiefgelaufen.</h2>
        <p className="muted">Deine Dateien sind sicher. Der Fehler wurde im Protokoll gespeichert.</p>
        <pre>{this.state.fehler.message}</pre>
        <button className="primary" onClick={() => this.setState({ fehler: null })}>
          Weiter
        </button>
      </div>
    );
  }
}

createRoot(document.getElementById('root')!).render(
  <Fehlergrenze>
    <App />
  </Fehlergrenze>,
);
