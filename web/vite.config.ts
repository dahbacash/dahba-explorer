import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// `pnpm dev` talks to an API server on API (default http://127.0.0.1:8600)
const api = process.env.API || 'http://127.0.0.1:8600';

export default defineConfig({
  plugins: [react()],
  server: { port: 5180, proxy: { '/api': api, '/info': api } },
  build: { target: 'es2022' },
});
