import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import { CompanionApp } from './components/CompanionApp'
import './styles.css'

const isCompanion = new URLSearchParams(window.location.search).get('window') === 'companion'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {isCompanion ? <CompanionApp /> : <App />}
  </StrictMode>
)
