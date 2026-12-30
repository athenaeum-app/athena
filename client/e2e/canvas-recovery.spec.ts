import { test, expect } from '@playwright/test'

for (const mobile of [false, true]) {
    const source = mobile ? 'a chosen backup' : 'recent deletions'
    test.describe('Selective Canvas recovery from ' + source, () => {
        test.use({ viewport: mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 }, hasTouch: mobile })

        test('previews and restores only the chosen Canvas with its original ID', async ({ page }) => {
            const request = page.request
            const post = async (path: string, data: object) => {
                const response = await request.post('/api/v1/' + path, { data })
                expect(response.ok(), path).toBeTruthy()
                return response.json()
            }
            const setup = await (await request.get('/api/v1/setup')).json()
            const credentials = { username: 'owner', password: 'password123', stay_logged_in: true }
            if (setup.needs_setup) await post('auth/register', { ...credentials, invite_id: '' })
            else await post('auth/login', credentials)
            const title = 'Restore from ' + source
            const target = await post('canvases', { title })
            const other = await post('canvases', { title: 'Leave deleted ' + source })
            const path = 'canvases/' + target.id
            const first = await post(path + '/nodes', { kind: 'sticky', x: 0, y: 0, w: 160, h: 100, content: 'Restored idea' })
            const second = await post(path + '/nodes', { kind: 'sticky', x: 250, y: 0, w: 160, h: 100, content: 'Next step' })
            await post(path + '/edges', { from_node: first.id, to_node: second.id })
            const backup = mobile ? await post('backups', {}) : undefined
            if (backup) {
                expect((await request.patch('/api/v1/' + path, { data: { title: 'Later edit' } })).ok()).toBeTruthy()
            }
            expect((await request.delete('/api/v1/' + path)).ok()).toBeTruthy()
            expect((await request.delete('/api/v1/canvases/' + other.id)).ok()).toBeTruthy()
            const live = await post('canvases', { title: 'Keep live ' + source })

            await page.goto('/')
            if (mobile) await page.getByRole('button', { name: 'More' }).click()
            await page.getByRole('button', { name: 'Canvas', exact: true }).first().click()
            if (mobile) await page.getByRole('button', { name: 'Canvases' }).click()
            await page.getByRole('button', { name: 'Recently deleted', exact: true }).click()
            if (backup) await page.getByLabel('Recovery source').selectOption(backup.name)
            await expect(page.getByText(other.title, { exact: true })).toBeVisible()
            await page.getByLabel('Search deleted Canvases').fill(title)
            await expect(page.getByText(other.title, { exact: true })).toHaveCount(0)
            await page.getByText(title, { exact: true }).click()
            await expect(page.getByText('2 nodes, 1 connection', { exact: true })).toBeVisible()
            await expect(page.getByRole('img', { name: 'Layout of ' + title })).toBeVisible()
            await page.getByRole('button', { name: 'Restore this Canvas' }).click()
            const surface = page.getByTestId('canvas-surface')
            await expect(surface.getByText('Restored idea', { exact: true })).toBeVisible()
            const restored = await (await request.get('/api/v1/' + path)).json()
            expect(restored.title).toBe(title)
            expect(restored.id).toBe(target.id)
            expect(restored.edges).toHaveLength(1)
            expect((await request.get('/api/v1/canvases/' + other.id)).status()).toBe(404)
            expect((await request.get('/api/v1/canvases/' + live.id)).ok()).toBeTruthy()
        })
    })
}
