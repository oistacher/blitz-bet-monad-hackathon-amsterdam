import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

const API = process.env.API_ORIGIN || 'http://localhost:8787'

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    strictPort: true,
    proxy: {
      // Streaming must not be buffered, or the board would arrive in bursts.
      '/api': { target: API, changeOrigin: true, ws: false },
    },
  },
  build: { outDir: 'dist', sourcemap: true },
})
