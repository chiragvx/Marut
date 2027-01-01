import { resolve } from 'node:path';
import { defineConfig } from 'vite';

export default defineConfig({
  root: '.',
  publicDir: 'public',
  base: './',
  worker: {
    format: 'es',
  },
  build: {
    target: 'es2022',
    outDir: 'dist',
    sourcemap: true,
    // Three pages: the landing page and the guide (no 3D engine), and the game.
    rollupOptions: {
      input: {
        main: resolve(__dirname, 'index.html'),
        play: resolve(__dirname, 'play/index.html'),
        howToPlay: resolve(__dirname, 'how-to-play/index.html'),
      },
    },
  },
  server: {
    host: true,
    port: 5173,
  },
});
