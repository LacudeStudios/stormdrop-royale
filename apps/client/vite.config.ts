import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

/**
 * Dev-only: POST a canvas data URL to /__dev/screenshot?name=x and it is saved
 * to apps/client/.screenshots/x.jpg. Used for automated visual play-testing.
 * Never included in production builds.
 */
function devScreenshots(): Plugin {
  return {
    name: 'stormdrop-dev-screenshots',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use('/__dev/screenshot', (req, res) => {
        if (req.method !== 'POST') { res.statusCode = 405; res.end(); return; }
        const name = (new URL(req.url ?? '', 'http://x').searchParams.get('name') ?? 'shot').replace(/[^\w-]/g, '');
        const chunks: Buffer[] = [];
        req.on('data', (c: Buffer) => chunks.push(c));
        req.on('end', () => {
          const data = Buffer.concat(chunks).toString().replace(/^data:image\/\w+;base64,/, '');
          const dir = resolve(fileURLToPath(new URL('.', import.meta.url)), '.screenshots');
          mkdirSync(dir, { recursive: true });
          writeFileSync(resolve(dir, `${name}.jpg`), Buffer.from(data, 'base64'));
          res.end('ok');
        });
      });
    },
  };
}

export default defineConfig({
  // Relative paths: the built game works from any folder (e.g. https://<user>.gitlab.io/<project>/).
  base: './',
  plugins: [react(), devScreenshots()],
  server: { port: 5173 },
  build: {
    target: 'es2022',
    sourcemap: true,
    // three.js alone is ~550 kB minified (135 kB gzipped); it is split into its own cached chunk.
    chunkSizeWarningLimit: 600,
    rollupOptions: {
      output: {
        // Three.js is large and changes rarely: keep it in its own cacheable chunk.
        manualChunks: (id) => (id.includes('node_modules/three') ? 'three' : undefined),
      },
    },
  },
});
