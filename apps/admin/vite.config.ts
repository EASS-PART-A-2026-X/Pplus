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
    // Diagnostic for the devtunnel stall: TUNNEL=1 turns HMR off so the browser doesn't hold a websocket on the tunnel.
    hmr: process.env.TUNNEL ? false : undefined,
  },
  preview: { port: 3000 },
  // Routes and the three.js scene are lazy chunks; React and three get their own long-lived chunks so
  // an app release does not invalidate them in the browser cache.
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 800,
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            { name: 'react', test: /node_modules[\/](react|react-dom|react-router|scheduler)[\/]/, priority: 2 },
            { name: 'three', test: /node_modules[\/]three[\/]/, priority: 2 },
          ],
        },
      },
    },
  },
});
