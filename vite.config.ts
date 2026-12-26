import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const pkg = JSON.parse(
  readFileSync(resolve(__dirname, 'package.json'), 'utf-8'),
) as {
  version?: string;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
};

const cleanVer = (raw?: string) => (raw ?? 'unknown').replace(/^[\^~]/, '');

export default defineConfig({
  plugins: [react()],
  clearScreen: false,
  define: {
    __APP_VERSION__: JSON.stringify(cleanVer(pkg.version)),
    __APP_REACT_VERSION__: JSON.stringify(cleanVer(pkg.dependencies?.react)),
    __APP_VITE_VERSION__: JSON.stringify(cleanVer(pkg.devDependencies?.vite)),
  },
  server: {
    port: 1420,
    strictPort: true,
    watch: {
      ignored: ['**/src-tauri/**'],
    },
  },
});
