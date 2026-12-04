import fs from 'fs';
import path from 'path';
import { defineConfig, Plugin } from 'vite';
import react from '@vitejs/plugin-react';

function githubPagesRootPlugin(): Plugin {
  return {
    name: 'github-pages-root-support',
    transformIndexHtml: {
      order: 'pre',
      handler(html, ctx) {
        if (ctx.server) {
          // In `vite dev`, load directly from TypeScript source entry
          return html.replace(/\.\/assets\/app\.js(\?[^"']*)?/, '/index.tsx');
        }
        // During `vite build`, transform ./assets/app.js back to ./index.tsx so Rollup bundles index.tsx
        return html.replace(/\.\/assets\/app\.js(\?[^"']*)?/, './index.tsx');
      },
    },
    closeBundle() {
      // Sync all compiled bundles/chunks from dist/assets/ to ./assets/ so GitHub Pages root deployment works cleanly
      const distAssetsDir = path.resolve(__dirname, 'dist/assets');
      const rootAssetsDir = path.resolve(__dirname, 'assets');
      if (!fs.existsSync(distAssetsDir)) return;

      fs.mkdirSync(rootAssetsDir, { recursive: true });
      const builtFiles = fs.readdirSync(distAssetsDir);
      const builtSet = new Set(builtFiles);

      // Remove stale chunks from ./assets/
      for (const existing of fs.readdirSync(rootAssetsDir)) {
        if (!builtSet.has(existing)) {
          fs.rmSync(path.join(rootAssetsDir, existing), { force: true });
        }
      }

      // Copy fresh bundles
      for (const file of builtFiles) {
        fs.copyFileSync(path.join(distAssetsDir, file), path.join(rootAssetsDir, file));
      }
    },
  };
}

export default defineConfig({
  base: './',
  server: {
    port: 3000,
    host: '0.0.0.0',
  },
  plugins: [react(), githubPagesRootPlugin()],
  build: {
    copyPublicDir: false,
    target: 'es2022',
    minify: 'esbuild',
    sourcemap: false,
    chunkSizeWarningLimit: 1200,
    rollupOptions: {
      output: {
        entryFileNames: 'assets/app.js',
        chunkFileNames: 'assets/[name].js',
        assetFileNames: 'assets/[name].[ext]',
        manualChunks(id) {
          if (!id.includes('node_modules')) return;
          if (id.includes('three') || id.includes('@react-three')) return 'vendor-three';
          if (id.includes('jszip')) return 'vendor-jszip';
          if (id.includes('lucide-react')) return 'vendor-icons';
          if (id.includes('react-dom') || id.includes('/react/') || id.includes('\\react\\')) return 'vendor-react';
        },
      },
    },
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, '.'),
    },
  },
});
