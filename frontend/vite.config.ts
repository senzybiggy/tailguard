import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  server: {
    // Dev mode: the TailGuard API server (agent package, `npm run server`)
    // holds the live state and the approve/reject endpoints.
    proxy: {
      '/api': 'http://localhost:8787',
    },
  },
})
