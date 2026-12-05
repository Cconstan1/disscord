import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import { AccessGate } from './components/AccessGate.tsx'
import { AuthProvider } from './hooks/AuthProvider.tsx'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <AuthProvider>
      <AccessGate>
        <App />
      </AccessGate>
    </AuthProvider>
  </StrictMode>,
)
