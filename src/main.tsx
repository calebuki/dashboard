import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import { CompanionApp } from './components/CompanionApp'
import { ErrorBoundary } from './components/ErrorBoundary'
import { MarketsApp } from './components/MarketsApp'
import './styles.css'

const windowKind = new URLSearchParams(window.location.search).get('window')

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary>
      {windowKind === 'companion' ? (
        <CompanionApp />
      ) : windowKind === 'markets' ? (
        <MarketsApp />
      ) : (
        <App />
      )}
    </ErrorBoundary>
  </StrictMode>
)
