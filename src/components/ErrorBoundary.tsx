import { Component, type ErrorInfo, type ReactNode } from 'react'

interface ErrorBoundaryState {
  error: Error | null
}

/** Catches unexpected React render errors so a pane recovers cleanly instead of going blank. */
export class ErrorBoundary extends Component<{ children: ReactNode }, ErrorBoundaryState> {
  state: ErrorBoundaryState = { error: null }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error }
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('Renderer error boundary caught:', error, info.componentStack)
  }

  render(): ReactNode {
    if (!this.state.error) return this.props.children
    return (
      <main
        style={{
          height: '100%',
          display: 'grid',
          placeItems: 'center',
          padding: '24px',
          background: 'var(--paper)',
          color: 'var(--ink)'
        }}
      >
        <div
          style={{
            maxWidth: '320px',
            display: 'flex',
            flexDirection: 'column',
            gap: '12px',
            padding: '16px',
            border: '2px solid var(--line)',
            borderRadius: '16px',
            background: 'var(--surface)'
          }}
        >
          <strong style={{ fontSize: '16px', fontWeight: 800 }}>Something went wrong</strong>
          <p style={{ margin: 0, fontSize: '13px', color: 'var(--ink-soft)', wordBreak: 'break-word' }}>
            {this.state.error.message || 'An unexpected error occurred.'}
          </p>
          <button
            type="button"
            className="soft-button sm"
            onClick={() => {
              this.setState({ error: null })
              window.location.reload()
            }}
          >
            Reload
          </button>
        </div>
      </main>
    )
  }
}
