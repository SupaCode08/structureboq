import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import {defineConfig} from 'vite';
import {engineIdentityPlugin} from './scripts/gen_engine_identity';

export default defineConfig(() => {
  return {
    // GitHub Pages serves the site under /<repo>/; the deploy workflow sets BASE_PATH
    base: process.env.BASE_PATH || '/',
    plugins: [engineIdentityPlugin(), react(), tailwindcss()],
    optimizeDeps: {
      // @mlightcad/libredwg-web ships a WASM loader that breaks Vite dev pre-bundling if optimized
      exclude: ['@mlightcad/libredwg-web'],
    },
    resolve: {
      alias: {
        '@': path.resolve(import.meta.dirname, '.'),
      },
    },
    server: {
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
