import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

export default defineConfig({
  root: 'apps/desktop/renderer',
  base: './',
  plugins: [react(), tailwindcss()],
  build: { outDir: '../../../dist/renderer', emptyOutDir: true, sourcemap: false, modulePreload: { polyfill: false } },
})
