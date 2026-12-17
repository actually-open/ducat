import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const api = process.env.FLORIN_API_URL ?? 'http://localhost:4000';

// The API is proxied so the session cookie is same-origin in development.
export default defineConfig({
  plugins: [react()],
  // Prerendered pages use small standalone scripts, without loading the app.
  build: { rolldownOptions: { input: ['index.html', 'src/site/static-page.ts', 'src/site/calculator-page.ts'] } },
  server: {
    port: 5173,
    // /l/<token> is a link the assistant sent: the server answers it, with a preview and a way on to the app
    proxy: { '/api': { target: api, changeOrigin: false }, '/l/': { target: api, changeOrigin: false }, '/go/': { target: api, changeOrigin: false } },
  },
  // `vite preview` serves the production build against the same API, to judge real speed
  preview: {
    port: 4173,
    proxy: { '/api': { target: api, changeOrigin: false }, '/l/': { target: api, changeOrigin: false }, '/go/': { target: api, changeOrigin: false } },
  },
});
