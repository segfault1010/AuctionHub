import { defineConfig } from 'vite';

export default defineConfig({
  server: {
    host: '127.0.0.1',
    fs: {
      // A custom list replaces Vite's defaults. Keep those protections too.
      deny: [
        '.env', '.env.*', '*.{crt,pem,key,p12,pfx,cer,der}', '.npmrc', '.yarnrc.yml', '**/.git/**',
        '**/var/**', '*.sqlite*', '*.db*', '**/supabase/.temp/**', '**/.aws/**', '**/.vercel/**',
      ],
    },
    proxy: { '/api': 'http://127.0.0.1:3000' },
  },
});
