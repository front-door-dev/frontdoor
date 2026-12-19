import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { frontdoor } from '@front-door/vite';

export default defineConfig({
  plugins: [frontdoor({ app: { name: 'SkyBook', description: 'Search, compare and book flights.' } }), react()],
  server: { port: 5173, strictPort: true },
});
