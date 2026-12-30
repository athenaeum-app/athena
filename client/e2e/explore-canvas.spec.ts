import { expect, test, type APIRequestContext, type Locator } from '@playwright/test'
import type { Canvas, Moment } from '../src/api'

async function post<Result>(request: APIRequestContext, path: string, data: unknown): Promise<Result> {
    const response = await request.post('/api/v1/' + path, { data })
    await expect(response).toBeOK()
    return response.json()
}

async function expectPrimaryAction(button: Locator) {
    await expect(button).toBeEnabled()
    const ratio = await button.evaluate(element => {
        const context = document.createElement('canvas').getContext('2d')!
        const luminance = (color: string) => {
            context.clearRect(0, 0, 1, 1)
            context.fillStyle = color
            context.fillRect(0, 0, 1, 1)
            const [r, g, b, alpha] = context.getImageData(0, 0, 1, 1).data
            if (alpha !== 255) throw new Error('Expected a solid action colour')
            const linear = (value: number) => value <= 10 ? value / 3294.6 : Math.pow((value / 255 + 0.055) / 1.055, 2.4)
            return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b)
        }
        const style = getComputedStyle(element)
        const text = luminance(style.color)
        const background = luminance(style.backgroundColor)
        return (Math.max(text, background) + 0.05) / (Math.min(text, background) + 0.05)
    })
    expect(ratio).toBeGreaterThanOrEqual(4.5)
}

for (const [device, viewport, hasTouch] of [
    ['desktop', { width: 1440, height: 900 }, false],
    ['phone', { width: 390, height: 844 }, true],
] as const) {
    test.describe('Explore in Canvas on ' + device, () => {
        test.use({ viewport, hasTouch })

        test('saves directed references and follows the backlink to the correct node', async ({ page }) => {
            const request = page.request
            const setup = await (await request.get('/api/v1/setup')).json()
            await post(request, setup.needs_setup ? 'auth/register' : 'auth/login', {
                username: 'owner', password: 'password123', stay_logged_in: true,
            })
            const [archive] = await (await request.get('/api/v1/archives')).json()
            const target = await post<Moment>(request, 'moments', {
                title: 'Soil survey ' + device, content: 'Loam', archive_id: archive.id,
            })
            const source = await post<Moment>(request, 'moments', {
                title: 'Planting plan ' + device, content: '[[' + target.id + ']]', archive_id: archive.id,
            })

            // The swiper opens the source itself. On desktop the inline
            // Preview opens the target, exercising the reverse traversal.
            const root = hasTouch ? source : target
            const other = hasTouch ? target : source
            const dialog = page.getByRole('dialog', { name: 'Connections and Canvas' })
            const openConnections = async () => {
                await page.goto('/')
                if (hasTouch) await page.getByRole('heading', { name: source.title, exact: true }).tap()
                else await page.locator(`[data-moment-id="${source.id}"]`).getByText(target.title, { exact: true }).click()
                const actions = page.getByRole('group', { name: 'Moment actions' })
                const connections = actions.getByRole('button', { name: 'Connections for ' + root.title, exact: true })
                await expect(connections).toBeVisible()
                const positions = await actions.getByRole('button').evaluateAll(buttons => buttons.map(button => {
                    const { y, width, height } = button.getBoundingClientRect()
                    return [y, width, height].join(',')
                }))
                expect(new Set(positions).size).toBe(1)
                await connections.click()
                await expect(dialog.getByText(other.title, { exact: true })).toBeVisible()
            }

            await openConnections()
            await expectPrimaryAction(dialog.getByRole('button', { name: 'Add to Canvas', exact: true }))
            await dialog.getByRole('button', { name: 'Explore in Canvas' }).click()
            await expect(dialog.locator('svg line')).toHaveCount(1)
            await dialog.getByRole('button', { name: 'Save to Canvas (2)' }).click()
            const title = 'Spring planting ' + device
            const create = dialog.getByRole('button', { name: 'New Canvas', exact: true })
            await dialog.getByLabel('New Canvas name').fill('  ')
            await expect(create).toBeDisabled()
            await dialog.getByLabel('New Canvas name').fill(title)
            await expectPrimaryAction(create)
            const saved = page.waitForResponse(response => response.url().endsWith('/api/v1/canvases/collect'))
            await dialog.getByRole('button', { name: 'New Canvas', exact: true }).click()
            const canvas: Canvas = await (await saved).json()
            const nodeId = (moment: Moment) => canvas.nodes.find(node => node.content === moment.id)!.id
            expect(canvas.edges).toEqual([
                expect.objectContaining({ from_node: nodeId(source), to_node: nodeId(target) }),
            ])
            const surface = page.getByTestId('canvas-surface')
            await expect(surface.locator('[data-node-kind="moment-ref"]')).toHaveCount(2)

            await openConnections()
            await dialog.getByText(title, { exact: true }).click()
            const selected = surface.locator(`[data-node-id="${nodeId(root)}"]`)
            await expect(selected).toHaveClass(/ring-highlight-strongest/)
            await expect(selected).toBeInViewport()
        })
    })
}
