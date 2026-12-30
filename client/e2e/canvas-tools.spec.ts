import { expect, test } from '@playwright/test'

for (const mobile of [false, true]) {
    const device = mobile ? 'mobile' : 'desktop'
    test.describe('Canvas tools on ' + device, () => {
        test.use({ viewport: mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 }, hasTouch: mobile })

        test('edit a connection, search, collapse a frame and export', async ({ page }) => {
            const post = async (path: string, data: object) => {
                const result = await page.request.post('/api/v1/' + path, { data })
                expect(result.ok(), path).toBeTruthy()
                return result.json()
            }
            const setup = await (await page.request.get('/api/v1/setup')).json()
            const credentials = { username: 'owner', password: 'password123', stay_logged_in: true }
            if (setup.needs_setup) await post('auth/register', { ...credentials, invite_id: '' })
            else await post('auth/login', credentials)
            const title = 'Connection editor ' + device
            const canvas = await post('canvases', { title })
            const path = 'canvases/' + canvas.id
            const source = await post(path + '/nodes', { x: 0, y: 0, w: 160, h: 120, kind: 'sticky', content: 'Research' })
            const target = await post(path + '/nodes', { x: 390, y: 0, w: 160, h: 120, kind: 'sticky', content: 'Prototype' })
            await post(path + '/edges', { from_node: source.id, to_node: target.id })

            await page.goto('/')
            if (mobile) await page.getByRole('button', { name: 'More' }).click()
            await page.getByRole('button', { name: 'Canvas', exact: true }).first().click()
            if (mobile) await page.getByRole('button', { name: 'Canvases' }).click()
            await page.getByText(title, { exact: true }).click()
            const surface = page.getByTestId('canvas-surface')
            const line = surface.locator('line[stroke="transparent"]')
            await expect(line).toHaveCount(1)
            // A horizontal SVG line has no height in its DOM bounding box.
            // Its painted stroke still accepts pointer events at the midpoint.
            const midpoint = await line.evaluate(async element => {
                await new Promise(requestAnimationFrame)
                const box = element.getBoundingClientRect()
                return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
            })
            if (mobile) await page.touchscreen.tap(midpoint.x, midpoint.y)
            else await page.mouse.click(midpoint.x, midpoint.y)
            await page.getByPlaceholder('How are these connected?').fill('informs')
            await page.getByRole('button', { name: 'Save', exact: true }).click()
            await expect(surface.locator('svg text').filter({ hasText: 'informs' })).toBeVisible()

            const tools = page.getByTitle('Canvas tools', { exact: true })
            await tools.click()
            await page.getByPlaceholder('Search nodes, frames and connections').fill('Research')
            await page.getByRole('button', { name: 'Research', exact: true }).click()
            await tools.click()
            await page.getByPlaceholder('Frame name').fill('Discovery')
            await page.getByRole('button', { name: 'Group', exact: true }).click()
            await page.getByRole('button', { name: 'Collapse frame' }).click()
            await expect(surface.getByText('Research', { exact: true })).toHaveCount(0)
            await page.getByRole('button', { name: 'Expand frame' }).click()
            await expect(surface.getByText('Research', { exact: true })).toBeVisible()
            await page.getByTitle('Mini-map', { exact: true }).click()
            await expect(page.getByRole('img', { name: 'Canvas mini-map' })).toBeVisible()
            await tools.click()
            for (const format of ['SVG', 'PNG', 'PDF']) {
                const event = page.waitForEvent('download')
                await page.getByRole('button', { name: format, exact: true }).click()
                const download = await event
                expect(download.suggestedFilename()).toBe(title + '.' + format.toLowerCase())
                expect(await download.failure()).toBeNull()
            }
        })
    })
}
