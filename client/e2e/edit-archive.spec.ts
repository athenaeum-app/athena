import { expect, test } from '@playwright/test'

for (const mobile of [false, true]) {
    const device = mobile ? 'phone' : 'desktop'
    test.describe(`Move a Moment on ${device}`, () => {
        test.use({ viewport: mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 }, hasTouch: mobile })

        test('saving an Archive change persists after reload', async ({ page }) => {
            const request = page.request
            const setup = await (await request.get('/api/v1/setup')).json()
            const action = setup.needs_setup ? 'register' : 'login'
            const login = await request.post('/api/v1/auth/' + action, {
                data: { username: 'owner', password: 'password123', stay_logged_in: true },
            })
            expect(login.ok()).toBeTruthy()
            const [original] = await (await request.get('/api/v1/archives')).json()
            const run = Date.now()
            const destination = await (await request.post('/api/v1/archives', { data: { name: 'Moved ' + run } })).json()
            const title = 'Move this Moment on ' + device + ' ' + run
            const moment = await (await request.post('/api/v1/moments', {
                data: { archive_id: original.id, title, content: 'Keep this body.' },
            })).json()
            try {
                await page.goto('/')
                if (mobile) {
                    await page.getByText(title, { exact: true }).first().tap()
                    await page.getByTitle('Edit this moment').tap()
                } else {
                    const card = page.getByTestId('moment-card').filter({ hasText: title })
                    await card.hover()
                    await card.getByRole('button', { name: 'Edit Moment', exact: true }).click()
                }
                const modal = page.locator('.fixed').filter({ hasText: 'Edit Moment' }).first()
                const picker = modal.locator('select').first()
                await expect(picker).toHaveValue(original.id)
                await picker.selectOption(destination.id)
                await modal.getByRole('button', { name: 'Save', exact: true }).click()
                await expect(modal).toBeHidden()
                await page.reload()
                await expect(page.getByText(title, { exact: true }).first()).toBeVisible()
                const stored = await (await request.get('/api/v1/moments/' + moment.id)).json()
                expect(stored).toMatchObject({ archive_id: destination.id, content: 'Keep this body.' })
            } finally {
                await request.delete('/api/v1/moments/' + moment.id)
            }
        })
    })
}
