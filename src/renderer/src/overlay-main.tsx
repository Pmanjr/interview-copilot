import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { OverlayView } from './OverlayView'
import { initStore } from './store'
import './styles.css'

void initStore().then(() => {
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <OverlayView />
    </StrictMode>
  )
})
