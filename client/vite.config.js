import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  envDir: '..',
  envPrefix: 'VITE_',
  server: { host: '0.0.0.0' },
  test: {
    environment: 'jsdom',
    include: ['src/**/*.test.{js,jsx}'],
    clearMocks: true,
    pool: 'threads',
    maxWorkers: 1,
    minWorkers: 1
  }
});
