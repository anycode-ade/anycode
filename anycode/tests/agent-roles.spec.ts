import { test, expect } from '@playwright/test';

test.describe('Agent Roles & Prompt Presets (Demo Mode)', () => {
    test('creates a custom role, persists across reload, applies defaults on launch, and keeps templates working', async ({ page }) => {
        await page.goto('/');

        // Built-in SDD roles are visible in the agent launcher out of the box
        const rolesBar = page.getByRole('radiogroup', { name: 'Select agent role' });
        await expect(rolesBar).toBeVisible({ timeout: 10000 });
        await expect(rolesBar.getByRole('radio', { name: 'Default' })).toBeVisible();
        await expect(rolesBar.getByRole('radio', { name: 'Spec Drafter' })).toBeVisible();
        await expect(rolesBar.getByRole('radio', { name: 'Implementer' })).toBeVisible();
        await expect(rolesBar.getByRole('radio', { name: 'Pre-PR Reviewer' })).toBeVisible();

        // Open Agent Settings via "+ Manage"
        await page.getByRole('button', { name: 'Manage roles' }).click();
        const rolesSection = page.locator('#agent-settings-roles');
        await expect(rolesSection).toBeVisible();

        // Create a custom role with override mode and default model/reasoning
        await rolesSection.getByRole('button', { name: 'Add Role' }).click();
        await rolesSection.getByPlaceholder('e.g. Spec Drafter').fill('Release Auditor');
        await rolesSection.getByRole('radio', { name: 'Override' }).click();
        await rolesSection
            .getByPlaceholder('Short one-line summary shown in the launcher')
            .fill('Checks release readiness');
        await rolesSection
            .getByPlaceholder('System instructions applied when starting a session with this role...')
            .fill('Verify changelogs, tests, and version bumps strictly.');
        await rolesSection.getByPlaceholder('e.g. claude-sonnet-4').fill('claude-opus-4');
        await rolesSection.getByPlaceholder('e.g. high, medium, low').fill('high');
        await rolesSection.getByRole('button', { name: 'Save Role' }).click();

        await expect(rolesSection.getByText('Release Auditor')).toBeVisible();

        // Reload page and confirm persistence
        await page.reload();
        const rolesBarAfterReload = page.getByRole('radiogroup', { name: 'Select agent role' });
        await expect(rolesBarAfterReload).toBeVisible({ timeout: 10000 });
        const customRolePill = rolesBarAfterReload.getByRole('radio', { name: 'Release Auditor' });
        await expect(customRolePill).toBeVisible();

        // Select custom role and launch Demo Agent
        await customRolePill.click();
        await expect(page.locator('.acp-pane-role-summary')).toContainText('Checks release readiness');
        await expect(page.locator('.acp-pane-role-summary')).toContainText('override');

        await page.getByTitle('Start Demo Agent as Release Auditor in').click();
        const promptInput = page.getByPlaceholder('Ask anything...');
        await expect(promptInput).toBeEnabled({ timeout: 10000 });

        // Role badge appears in the session empty state alongside existing quick prompt templates
        await expect(page.locator('.acp-empty-templates-role')).toHaveText('Release Auditor');
        await expect(page.getByRole('button', { name: 'Explain current diff' })).toBeVisible();

        // Role default model & reasoning were automatically applied
        const modelSelect = page.locator('#acp-model-select');
        const reasoningSelect = page.locator('#acp-reasoning-select');
        await expect(modelSelect).toHaveValue('claude-opus-4');
        await expect(reasoningSelect).toHaveValue('high');

        // Manual override works and does not get reverted by role defaults
        await modelSelect.selectOption('gpt-5');
        await expect(modelSelect).toHaveValue('gpt-5');

        // Existing quick prompt templates still work cleanly
        await page.getByRole('button', { name: 'Explain current diff' }).click();
        await expect(page.getByText('Explain current diff').first()).toBeVisible({ timeout: 10000 });
    });

    test('duplicates, edits, reorders, deletes custom roles and resets built-in roles', async ({ page }) => {
        await page.goto('/');
        await page.getByRole('button', { name: 'Manage roles' }).click();
        const rolesSection = page.locator('#agent-settings-roles');
        await expect(rolesSection).toBeVisible();

        // Duplicate a built-in role
        await rolesSection.getByRole('button', { name: 'Duplicate Spec Drafter' }).click();
        await expect(rolesSection.getByText('Spec Drafter (Copy)')).toBeVisible();

        // Edit the duplicated role
        await rolesSection.getByRole('button', { name: 'Edit Spec Drafter (Copy)' }).click();
        await rolesSection.getByPlaceholder('e.g. Spec Drafter').fill('API Designer');
        await rolesSection.getByRole('button', { name: 'Save', exact: true }).click();
        await expect(rolesSection.getByText('API Designer')).toBeVisible();

        // Reorder API Designer up to first position
        await rolesSection.getByRole('button', { name: 'Move API Designer up' }).click();
        await expect(rolesSection.locator('.agent-role-item-name').first()).toHaveText('API Designer');

        // Delete API Designer
        await rolesSection.getByRole('button', { name: 'Delete API Designer' }).click();
        await expect(rolesSection.getByText('API Designer')).toHaveCount(0);

        // Edit and reset built-in Spec Drafter
        await rolesSection.getByRole('button', { name: 'Edit Spec Drafter' }).click();
        await rolesSection.getByPlaceholder('e.g. Spec Drafter').fill('Renamed Drafter');
        await rolesSection.getByRole('button', { name: 'Save', exact: true }).click();
        await expect(rolesSection.getByText('Renamed Drafter')).toBeVisible();

        await rolesSection.getByRole('button', { name: 'Reset Renamed Drafter to defaults' }).click();
        await expect(rolesSection.getByText('Spec Drafter', { exact: true })).toBeVisible();
    });
});
