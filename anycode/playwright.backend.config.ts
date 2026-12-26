import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
    testDir: './tests-backend',
    fullyParallel: false,
    workers: 1,
    retries: 0,
    reporter: 'list',
    timeout: 60_000,
    use: {
        trace: 'on-first-retry',
    },
    projects: [
        {
            name: 'chromium',
            use: {
                ...devices['Desktop Chrome'],
                ...(process.env.CI ? {} : { channel: 'chrome' }),
            },
        },
    ],
});
