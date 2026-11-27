import { defineConfig } from 'vite';

// base: './' -> every path is relative, so the build works in any sub-folder
// (GitHub Pages: /<repo>/babylon/ or /<repo>/preview/<branch>/babylon/).
export default defineConfig({
  base: './',
  // Havok ships a .wasm next to its JS: Vite must not pre-bundle it.
  optimizeDeps: { exclude: ['@babylonjs/havok'] },
  build: { outDir: 'dist', chunkSizeWarningLimit: 8000, target: 'es2022' },
});
