import { defineConfig } from '@playwright/test';
import { existsSync, readdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Automation must not drive the everyday Chrome app: use HANCRAFT_CHROME or Chrome for Testing (headless,
// temporary profile). Falls back to the Chrome channel only if neither exists.
const cft = path.join(os.homedir(), '.local/share/chrome-devtools-mcp/chrome-for-testing');
const cftBinary = existsSync(cft) ? readdirSync(cft).sort().map(v => path.join(cft, v, 'Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing')).filter(existsSync).at(-1) : undefined;
const executablePath = process.env.HANCRAFT_CHROME || cftBinary;

export default defineConfig({
  testDir: './tests/e2e', timeout: 30000, expect: { timeout: 5000 }, fullyParallel: false, workers: 1,
  reporter: [['list'], ['html', { open: 'never' }]],
  use: { ...(executablePath ? { launchOptions: { executablePath } } : { channel: 'chrome' }), headless: true,
    baseURL: 'http://127.0.0.1:5179', viewport: { width: 1440, height: 1024 }, screenshot: 'only-on-failure', trace: 'retain-on-failure' },
  webServer: { command: 'npm run dev -- --port 5179 --strictPort', url: 'http://127.0.0.1:5179', reuseExistingServer: false, timeout: 30000 },
});
