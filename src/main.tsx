import { StrictMode, useState } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import Startup from './Startup.tsx'

export function ApplicationRoot() {
  const [ready, setReady] = useState(false)
  return ready ? <App /> : <Startup onReady={() => setReady(true)} />
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ApplicationRoot />
  </StrictMode>,
)
