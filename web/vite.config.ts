import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { packed } from './packed.ts';
import { words } from './words.ts';

// CRM_PORT и WEB_PORT позволяют держать несколько копий системы одновременно.
const env = (globalThis as unknown as { process: { env: Record<string, string | undefined> } }).process.env;

const port = Number(env.WEB_PORT ?? 5180);

export default defineConfig({
  plugins: [words(), react(), packed()],
  // У каждой копии свой кэш: тогда несколько копий не мешают друг другу.
  cacheDir: `../node_modules/.vite-${port}`,
  server: {
    port,
    strictPort: true,
    // /mcp и /.well-known: сюда приходят ИИ-агенты.
    proxy: Object.fromEntries(['/api', '/mcp', '/.well-known'].map((path) => [path, { target: `http://127.0.0.1:${env.CRM_PORT ?? 4000}`, changeOrigin: false }])),
  },
  build: {
    chunkSizeWarningLimit: 1200,
    // Стили одним файлом: по частям их порядок зависел бы от того, какой раздел человек открыл раньше.
    cssCodeSplit: false,
    // Каждый значок отдельным файлом это десятки лишних запросов на первой странице.
    rolldownOptions: { output: { codeSplitting: { groups: [{ name: 'icons', test: /node_modules[\\/]lucide-react/ }] } } },
  },
});
