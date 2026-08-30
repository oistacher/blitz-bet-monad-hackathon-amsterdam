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
  build: {
    outDir: 'dist',
    sourcemap: true,
    // The default target lets the minifier decide a -webkit- prefix alone is
    // enough for backdrop-filter and drop the standard property. Chromium
    // takes the unprefixed one and ignores the prefixed one, so the header
    // silently lost its frost. Pinning a modern target keeps both.
    cssTarget: 'chrome120',
  },
})
