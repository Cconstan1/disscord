import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import { AccessGate } from './components/AccessGate.tsx'
import { AuthProvider } from './hooks/AuthProvider.tsx'
import { SandboxPage } from './components/SandboxPage.tsx'

const isSandboxPage = window.location.pathname.replace(/\/+$/, '')
  === `${import.meta.env.BASE_URL}sandbox`.replace(/\/+$/, '')

if (!isSandboxPage) {
  window.history.scrollRestoration = 'manual'
  window.scrollTo(0, 0)
  window.addEventListener(
    'pageshow',
    () => window.scrollTo(0, 0),
    { once: true },
  )
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {isSandboxPage
      ? <SandboxPage />
      : (
        <AuthProvider>
          <AccessGate>
            <App />
          </AccessGate>
        </AuthProvider>
      )}
  </StrictMode>,
)
