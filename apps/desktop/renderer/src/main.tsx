import { createRoot } from 'react-dom/client'
import { App } from './App.tsx'
import './styles.css'
import { installTooltips } from './tooltips.ts'

installTooltips()

createRoot(document.getElementById('root')!).render(<App />)
