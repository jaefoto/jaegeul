import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import { cpSync } from 'node:fs';

export default defineConfig({
  base: './', plugins: [react(), { name: 'offline-samples', closeBundle() { cpSync('samples', 'dist/samples', { recursive: true }); } }],
  server: { watch: { ignored: ['**/release/**', '**/artifacts/**', '**/.package-stage*/**', '**/dist/**', '**/test-results/**', '**/playwright-report/**'] } },
  test: { environment: 'jsdom', include: ['src/**/*.test.ts', 'src/**/*.test.tsx', 'tests/**/*.test.ts', 'tests/**/*.test.tsx'], exclude: ['tests/e2e/**'] },
});
