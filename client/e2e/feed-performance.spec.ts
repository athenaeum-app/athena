import { expect, test, type Page } from '@playwright/test'

async function openLongFeed(page: Page) {
    const { needs_setup } = await (await page.request.get('/api/v1/setup')).json()
    const auth = await page.request.post(needs_setup ? '/api/v1/auth/register' : '/api/v1/auth/login', {
        data: { username: 'owner', password: 'password123', ...(needs_setup ? { invite_id: '' } : {}), stay_logged_in: true },
    })
    expect(auth.ok(), await auth.text()).toBeTruthy()
    const moments = Array.from({ length: 100 }, (_, index) => ({
        id: `long-${index}`,
        timestamp: new Date(2026, 1, 1, 0, 0, 100 - index).toISOString(),
        title: `Page item ${index}`,
        content: `**Markdown ${index}**\n\n\`\`\`js\nlet counter = ${index}\n\`\`\``,
        archive_id: 'sample',
        tag_ids: [],
    }))
    await page.route('**/api/v1/moments?*', route => route.fulfill({ json: moments }))
    await page.route('**/api/v1/moments/pinned', route => route.fulfill({ json: [] }))
    await page.route('**/api/v1/events?*', route => route.fulfill({ json: { events: [], current_version: 0 } }))
    await page.goto('/')
    return moments
}

test.describe('desktop Feed work', () => {
    test.use({ viewport: { width: 1440, height: 900 } })

    test('only renders nearby rich bodies and keeps them mounted after scrolling', async ({ page }) => {
        await openLongFeed(page)
        const cards = page.getByTestId('moment-card')
        await expect(cards).toHaveCount(100)
        await expect(cards.first().locator('pre .copy-btn')).toHaveCount(1)
        expect(await cards.locator('pre').count()).toBeLessThan(20)
        const distant = cards.nth(70)
        await expect(distant).toContainText('Markdown 70')
        await expect(distant.locator('pre')).toHaveCount(0)
        await distant.scrollIntoViewIfNeeded()
        await expect(distant.locator('pre .copy-btn')).toHaveCount(1)
        await expect(cards.first().locator('pre .copy-btn')).toHaveCount(1)
    })
})

test.describe('touch Feed work', () => {
    test.use({ viewport: { width: 390, height: 844 }, hasTouch: true })
    test('swipes across a window boundary without mounting the whole page', async ({ page }) => {
        await openLongFeed(page)
        const previews = page.locator('.moment-preview')
        await expect(previews).toHaveCount(3)
        for (let index = 1; index <= 4; index++) {
            await page.mouse.move(260, 390)
            await page.mouse.down()
            await page.mouse.move(90, 390, { steps: 6 })
            await page.mouse.up()
            await expect(page.getByText(`${index + 1} / 100`, { exact: true })).toBeVisible()
            const current = page.getByRole('heading', { name: `Page item ${index}`, exact: true })
            await expect(current).toBeInViewport({ ratio: 0.99 })
        }
        await expect(previews).toHaveCount(5)
        await expect(previews.locator('pre')).toHaveCount(5)
    })
})
