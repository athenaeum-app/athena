import { test, expect } from '@playwright/test'

for (const touch of [false, true]) {
    test.describe(touch ? 'Touch Tag management' : 'Desktop Tag management', () => {
        test.use({ hasTouch: touch, viewport: touch ? { width: 390, height: 844 } : { width: 1440, height: 900 } })

        test('renames a shared Tag while retaining Moment associations', async ({ page }) => {
            const request = page.request
            const { needs_setup } = await (await request.get('/api/v1/setup')).json()
            const login = await request.post('/api/v1/auth/' + (needs_setup ? 'register' : 'login'), {
                data: { username: 'owner', password: 'password123', stay_logged_in: true },
            })
            expect(login.ok()).toBeTruthy()
            const name = touch ? 'mobile-tag' : 'desktop-tag'
            const archive = (await (await request.get('/api/v1/archives')).json())[0]
            const tag = await (await request.post('/api/v1/tags', { data: { name, color: '#235fa0' } })).json()
            const moments: string[] = []
            try {
                for (const title of ['Reading list', 'Review list']) {
                    const result = await request.post('/api/v1/moments', {
                        data: { archive_id: archive.id, title, content: name, tag_ids: [tag.id] },
                    })
                    moments.push((await result.json()).id)
                }
                await page.goto('/')
                if (touch) {
                    await page.getByText('Filter', { exact: true }).click()
                    const chip = page.getByRole('button', { name: '#' + name, exact: true })
                    await chip.click({ delay: 600 })
                } else {
                    await page.getByTestId('tag-bar').getByText('#' + name, { exact: true }).click({ button: 'right' })
                }
                await expect(page.getByText('Changes apply to 2 Moments across the library.')).toBeVisible()
                await page.getByLabel('Name', { exact: true }).fill(name + '-renamed')
                await page.getByRole('button', { name: 'Save', exact: true }).click()
                await expect(page.getByRole('button', { name: '#' + name + '-renamed', exact: true }).first()).toBeVisible()
                // The filter and the Moment render from different collections.
                // A successful PATCH used to update only the filter chip.
                await expect(page.getByText('#' + name, { exact: true })).toHaveCount(0)
                if (touch) {
                    await page.keyboard.press('Escape')
                    await expect(page.getByText('#' + name + '-renamed', { exact: true }).first()).toBeVisible()
                } else {
                    await expect(page.getByTestId('moment-card').getByText('#' + name + '-renamed', { exact: true })).toHaveCount(2)
                }
                for (const id of moments) {
                    const moment = await (await request.get('/api/v1/moments/' + id)).json()
                    expect(moment.tag_ids).toEqual([tag.id])
                }
            } finally {
                for (const id of moments) await request.delete('/api/v1/moments/' + id)
                await request.delete('/api/v1/tags/' + tag.id)
            }
        })
    })
}
