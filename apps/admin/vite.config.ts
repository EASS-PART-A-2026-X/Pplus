import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// The backend's default CORS origin is http://localhost:3000, so the dev server uses that port.
// API calls go to /api/v1 on the same origin and are proxied, so CORS never applies in dev.
export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: { alias: { '@': new URL('./src', import.meta.url).pathname } },
  server: {
    // Listen on all interfaces and allow the VS Code dev tunnel host, so port forwarding works.
    host: true,
    allowedHosts: ['.devtunnels.ms'],
    port: 3000,
    strictPort: true,
    proxy: {
      '/api': { target: process.env.PPLUS_API_ORIGIN ?? 'http://localhost:8005', changeOrigin: true },
    },
  },
  preview: { port: 3000 },
  // ~206 KB gzipped in one chunk: inside the 250 KB app budget (00 §9). Split routes when it grows.
  build: { target: 'es2022', chunkSizeWarningLimit: 800 },
});
