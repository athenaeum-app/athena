import { test, expect } from '@playwright/test'

for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
    test.describe(`Release channel at ${viewport.width}px`, () => {
        test.use({ viewport, hasTouch: viewport.width === 390 })
        test('offers Experimental only for a distinct preview', async ({ page }) => {
            const { needs_setup } = await (await page.request.get('/api/v1/setup')).json()
            const auth = await page.request.post(needs_setup ? '/api/v1/auth/register' : '/api/v1/auth/login', {
                data: { username: 'owner', password: 'password123', stay_logged_in: true },
            })
            expect(auth.ok()).toBeTruthy()
            let available = false
            await page.route('**/api/v1/settings/channel', route => route.fulfill({ json: {
                channel: 'stable', version: 'v2.40.0', online: true, configured: true, experimentalAvailable: available,
            } }))
            await page.goto('/')
            await page.locator('body').press('Control+,')
            await page.getByTestId('settings-tabs').getByRole('button', { name: /Server/ }).click()
            await expect(page.getByRole('button', { name: 'Experimental unavailable' })).toBeDisabled()
            await page.screenshot({ path: `test-results/unavailable-${viewport.width}.png` })
            available = true
            await expect(page.getByRole('button', { name: 'Use Experimental' })).toBeEnabled({ timeout: 10000 })
        })
        test('shows the active channel and confirms recovery for a specific point', async ({ page }) => {
            const { needs_setup } = await (await page.request.get('/api/v1/setup')).json()
            const auth = await page.request.post(needs_setup ? '/api/v1/auth/register' : '/api/v1/auth/login', {
                data: { username: 'owner', password: 'password123', ...(needs_setup ? { invite_id: '' } : {}), stay_logged_in: true },
            })
            expect(auth.ok()).toBeTruthy()

            // Keep the deployment boundary entirely simulated. The server tests
            // exercise request publication with an isolated control directory.
            const recoveryAt = '2026-10-20T12:00:00Z'
            const commands: unknown[] = []
            await page.route('**/api/v1/settings/channel', async (route) => {
                if (route.request().method() === 'POST') {
                    commands.push(route.request().postDataJSON())
                    return route.fulfill({ status: 202, json: { queued: true } })
                }
                return route.fulfill({ json: {
                    channel: 'experimental', version: 'exp-20', stableVersion: 'v2.39.0', recoveryAt,
                    configured: true, online: true, canRollback: true, busy: commands.length > 0,
                } })
            })
            await page.goto('/')
            await expect(page.locator('header').getByText('Experimental', { exact: true })).toBeVisible()
            await page.locator('body').press('Control+,')
            await page.getByTestId('settings-tabs').getByRole('button', { name: /Server/ }).click()
            const panel = page.getByRole('region', { name: 'Release channel' })
            await expect(panel.getByRole('button', { name: 'Use Stable' })).toBeVisible()
            await expect(panel.getByRole('button', { name: 'Roll back software' })).toBeEnabled()
            await page.screenshot({ path: `test-results/channel-${viewport.width}.png` })
            await panel.getByRole('button', { name: /Restore library/ }).click()
            await expect(page.getByText(/Everyone will lose changes/)).toBeVisible()
            expect(commands).toHaveLength(0)
            const confirm = page.getByRole('button', { name: 'Restore library', exact: true })
            await expect(confirm).toBeDisabled()
            await page.locator('label').filter({ hasText: 'Type restore to confirm.' }).locator('..').getByRole('textbox').fill('restore')
            await confirm.click()
            await expect(panel.getByText(/Server update in progress/)).toBeVisible()
            expect(commands).toEqual([{ action: 'recover', recoveryAt }])
        })
    })
}
