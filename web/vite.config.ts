import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const api = process.env.FLORIN_API_URL ?? 'http://localhost:4000';

// The API is proxied so the session cookie is same-origin in development.
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: { '/api': { target: api, changeOrigin: false } },
  },
});
