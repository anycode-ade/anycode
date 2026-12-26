import { test, expect, type Page } from '@playwright/test';

/**
 * Extends DemoSocket's 1400ms turn-completion timer while `window.__holdDemoTurn` is true,
 * keeping DemoSocket streaming deterministically under CI load without modifying DemoSocket.
 */
const installDemoTurnHold = async (page: Page) => {
    await page.addInitScript(() => {
        const nativeSetTimeout = window.setTimeout.bind(window);
        window.setTimeout = ((handler: TimerHandler, timeout?: number, ...args: any[]) => {
            const heldDelay =
                (window as any).__holdDemoTurn && timeout === 1400
                    ? 10_000
                    : timeout;
            return nativeSetTimeout(handler, heldDelay, ...args);
        }) as typeof window.setTimeout;
    });
};

const setHoldDemoTurn = async (page: Page, hold: boolean) => {
    await page.evaluate((value) => {
        (window as any).__holdDemoTurn = value;
    }, hold);
};

const startDemoAgent = async (page: Page) => {
    await page.goto('/');
    await page.getByTitle('Start Demo Agent in').click();
    const promptInput = page.getByPlaceholder('Ask anything...');
    await expect(promptInput).toBeEnabled({ timeout: 10_000 });
    return promptInput;
};

test.describe('Agent double-Escape cancel shortcut', () => {
    let pageErrors: string[];

    test.beforeEach(async ({ page }) => {
        pageErrors = [];
        page.on('pageerror', (err) => {
            pageErrors.push(err.toString());
        });
        await installDemoTurnHold(page);
    });

    test.afterEach(async () => {
        expect(pageErrors, `Uncaught page errors: ${pageErrors.join('; ')}`).toHaveLength(0);
    });

    test('single Escape closes open search bar without cancelling streaming turn', async ({ page }) => {
        const promptInput = await startDemoAgent(page);
        await setHoldDemoTurn(page, true);
        await promptInput.fill('Inspect workspace files');
        await promptInput.press('Enter');

        const stopBtn = page.locator('.acp-stop-prompt-btn');
        await expect(stopBtn).toBeVisible({ timeout: 5_000 });

        // Open conversation search while streaming
        await page.keyboard.press('Control+f');
        const searchInput = page.getByRole('search').getByLabel('Find in conversation');
        await expect(searchInput).toBeFocused();

        // First Escape dismisses search bar only
        await searchInput.press('Escape');
        await expect(page.getByRole('search')).toHaveCount(0);
        await expect(stopBtn).toBeVisible();
        await expect(page.locator('.acp-double-esc-hint')).toHaveCount(0);

        // One more Escape right after closing search only arms the hint; does NOT cancel yet
        await page.keyboard.press('Escape');
        await expect(page.locator('.acp-double-esc-hint')).toBeVisible();
        await expect(stopBtn).toBeVisible();
    });

    test('single Escape closes open @ mention popover without cancelling streaming turn', async ({ page }) => {
        const promptInput = await startDemoAgent(page);
        await setHoldDemoTurn(page, true);
        await promptInput.fill('Inspect workspace files');
        await promptInput.press('Enter');

        const stopBtn = page.locator('.acp-stop-prompt-btn');
        await expect(stopBtn).toBeVisible({ timeout: 5_000 });

        // Type @ while streaming to open the file mention popover
        await promptInput.fill('@');
        await expect(page.locator('.acp-at-menu')).toBeVisible();

        // Single Escape closes the popover without arming or cancelling the turn
        await promptInput.press('Escape');
        await expect(page.locator('.acp-at-menu')).toHaveCount(0);
        await expect(stopBtn).toBeVisible();
        await expect(page.locator('.acp-double-esc-hint')).toHaveCount(0);
    });

    test('single Escape removes inline quote block without cancelling streaming turn', async ({ page }) => {
        const promptInput = await startDemoAgent(page);

        // Run a first turn (unheld) so there is a message in history to quote
        await promptInput.fill('First turn for quote');
        await promptInput.press('Enter');
        const stopBtn = page.locator('.acp-stop-prompt-btn');
        await expect(stopBtn).toBeVisible({ timeout: 5_000 });
        await expect(stopBtn).toBeHidden({ timeout: 5_000 });

        // Start a second streaming turn (held open so it cannot finish before assertions)
        await setHoldDemoTurn(page, true);
        await promptInput.fill('Second streaming turn');
        await promptInput.press('Enter');
        await expect(stopBtn).toBeVisible({ timeout: 5_000 });

        // Select text in the first user message and insert an inline quote while turn 2 streams
        await page.locator('.acp-message-user').first().evaluate((el) => {
            const range = document.createRange();
            range.selectNodeContents(el);
            const sel = window.getSelection();
            sel?.removeAllRanges();
            sel?.addRange(range);
        });
        const quoteBtn = page.locator('.acp-input-quote-star-btn');
        await expect(quoteBtn).toBeVisible({ timeout: 2_000 });
        await quoteBtn.click();

        const quoteBlock = page.locator('.acp-input-block-quote');
        await expect(quoteBlock).toBeVisible();
        const postQuoteTextarea = page.getByPlaceholder('Ask anything, add comment or instructions...');
        await expect(postQuoteTextarea).toBeFocused();

        // Single Escape removes the inline quote without arming or cancelling
        await postQuoteTextarea.press('Escape');
        await expect(quoteBlock).toHaveCount(0);
        await expect(stopBtn).toBeVisible();
        await expect(page.locator('.acp-double-esc-hint')).toHaveCount(0);
    });

    test('single Escape arms hint and expires without cancelling; rapid double Escape cancels the streaming turn', async ({ page }) => {
        const promptInput = await startDemoAgent(page);
        await setHoldDemoTurn(page, true);
        await promptInput.fill('Run a task to cancel via double escape');
        await promptInput.press('Enter');

        const stopBtn = page.locator('.acp-stop-prompt-btn');
        await expect(stopBtn).toBeVisible({ timeout: 5_000 });

        // Single Escape arms the hint, then expires after 500ms without cancelling
        await promptInput.press('Escape');
        await expect(page.locator('.acp-double-esc-hint')).toBeVisible();
        await expect(page.locator('.acp-double-esc-hint')).toHaveCount(0, { timeout: 2_000 });
        await expect(stopBtn).toBeVisible();

        // Back-to-back double Escape (no IPC assertions in between) cancels immediately
        await promptInput.press('Escape');
        await promptInput.press('Escape');
        await expect(stopBtn).toBeHidden({ timeout: 2_000 });
        await expect(page.locator('.acp-double-esc-hint')).toHaveCount(0);
    });
});
