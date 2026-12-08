import { defineConfig, devices } from '@playwright/test'

// Runs against the disposable Compose stack (scripts/test-stack.sh): the real API and PostgreSQL behind the frontend's
// /api proxy. Nothing is mocked here, and nothing is started by Playwright; the stack must already be running.
const baseURL = process.env.PLAYWRIGHT_BASE_URL
if (!baseURL) throw new Error('Set PLAYWRIGHT_BASE_URL to the running stack frontend, for example http://127.0.0.1:5173.')

export default defineConfig({
  testDir: './e2e-stack',
  outputDir: '../../.context/test-results-stack',
  fullyParallel: false,
  workers: 1,
  forbidOnly: !!process.env.CI,
  retries: 0,
  timeout: 90_000,
  reporter: [['list']],
  use: {
    ...devices['Desktop Chrome'],
    baseURL,
    timezoneId: 'Asia/Manila',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [{ name: 'real-stack-chromium' }],
})
