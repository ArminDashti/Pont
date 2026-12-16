import { defineConfig } from 'vite';

export default defineConfig({
  // Public base path; '/' locally, '/themisgate/' behind the srv-ai-gateway (set via VITE_BASE build arg).
  base: process.env.VITE_BASE || '/',
  server: {
    port: 9881,
    host: '127.0.0.1',
    proxy: {
      '/api': 'http://127.0.0.1:9880',
      '/health': 'http://127.0.0.1:9880',
    },
  },
});
