import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { crx } from '@crxjs/vite-plugin';
import manifest from './manifest.json';

export default defineConfig({
  plugins: [
    react(),
    crx({ manifest }),
  ],
  build: {
    outDir: 'dist',
    sourcemap: false,
    rollupOptions: {
      input: {
        // popup.html is used as the side panel — stays open across tab switches
        sidepanel: 'popup.html',
        micPermission: 'mic-permission.html',
      },
    },
  },
});
