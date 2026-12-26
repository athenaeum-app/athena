import { test, expect } from '@playwright/test'

for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
    test.describe(`Asset cleanup at ${viewport.width}px`, () => {
        test.use({ viewport, hasTouch: viewport.width === 390 })

        test('admins can review unused assets and change the grace period', async ({ page }) => {
            const { needs_setup } = await (await page.request.get('/api/v1/setup')).json()
            const auth = await page.request.post(needs_setup ? '/api/v1/auth/register' : '/api/v1/auth/login', {
                data: { username: 'owner', password: 'password123', ...(needs_setup ? { invite_id: '' } : {}), stay_logged_in: true },
            })
            expect(auth.ok()).toBeTruthy()
            const uploaded = await page.request.post('/api/v1/assets', {
                multipart: { file: { name: 'unused.txt', mimeType: 'text/plain', buffer: Buffer.from('unused') } },
            })
            expect(uploaded.ok()).toBeTruthy()
            const { id } = await uploaded.json()
            await page.addInitScript(assetID => {
                if (sessionStorage.getItem('seeded')) return
                sessionStorage.setItem('seeded', 'true')
                localStorage.setItem('athena-draft:inline-moment', JSON.stringify({
                    title: 'Private title', content: `Private text [clip](/api/v1/assets/${assetID})`,
                    tagIds: [], archiveId: '', savedAt: Date.now(),
                }))
            }, id)
            const sync = page.waitForResponse(response => response.url().endsWith('/api/v1/draft-assets'))
            await page.goto('/')
            const response = await sync
            expect(response.status()).toBe(204)
            expect(response.request().postDataJSON()).toEqual({ device_id: expect.any(String), asset_ids: [id] })
            expect((await page.request.delete(`/api/v1/assets/${id}`)).status()).toBe(409)
            await page.evaluate(() => localStorage.removeItem('athena-draft:inline-moment'))
            const release = page.waitForResponse(result => result.url().endsWith('/api/v1/draft-assets'))
            await page.reload()
            expect((await release).request().postDataJSON()).toEqual({ ...response.request().postDataJSON(), asset_ids: [] })
            await page.waitForLoadState('networkidle')
            await page.locator('body').press('Control+,')
            await page.getByTestId('settings-tabs').getByRole('button', { name: /Server/ }).click()
            const days = page.getByRole('spinbutton', { name: 'Grace period (days)' })
            await expect(days).toHaveValue('7')
            const section = page.locator('section').filter({ has: days }).last()
            await expect(section.getByText('Eligible now')).toBeVisible()
            await expect(section.getByRole('button', { name: 'Run cleanup' })).toBeDisabled()
            await days.fill('0')
            await expect(section.getByRole('button', { name: 'Save' })).toBeDisabled()
            for (const value of ['3', '7']) {
                await days.fill(value)
                await section.getByRole('button', { name: 'Save' }).click()
                await expect(days).toBeEnabled()
                expect((await (await page.request.get('/api/v1/settings')).json()).asset_grace_days).toBe(value)
            }
            await section.scrollIntoViewIfNeeded()
            await page.screenshot({ path: `test-results/cleanup-${viewport.width}.png` })
            expect((await page.request.delete(`/api/v1/assets/${id}`)).ok()).toBeTruthy()
        })
    })
}
