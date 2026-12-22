import { defineConfig } from 'vite';
import { liveToken } from './server/live-token.ts';

export default defineConfig({
  plugins: [liveToken()],
  build: {
    rollupOptions: {
      input: {
        main: 'index.html',
        lipsync: 'lipsync.html',
        live: 'live.html',
        alive: 'alive.html',
      },
    },
  },
});
