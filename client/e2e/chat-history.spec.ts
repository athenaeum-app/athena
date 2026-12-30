import { test, expect, type Page } from '@playwright/test'

async function signIn(page: Page): Promise<void> {
    const setup = (await (await page.request.get('/api/v1/setup')).json()) as { needs_setup: boolean }
    const [path, data] = setup.needs_setup
        ? ['/api/v1/auth/register', { username: 'owner', password: 'password123', invite_id: '', stay_logged_in: true }]
        : ['/api/v1/auth/login', { username: 'owner', password: 'password123', stay_logged_in: true }]
    const res = await page.request.post(path, { data })
    if (!res.ok()) throw new Error(`POST ${path} -> ${res.status()} ${await res.text()}`)
}

function message(index: number) {
    const timestamp = new Date(Date.UTC(2025, 0, 1, 0, index)).toISOString()
    return {
        id: 'msg-' + index, display_name: 'Taylor', created_at: timestamp, updated_at: timestamp,
        content: index === 49 ? 'https://x.com/example/status/123' : 'History entry ' + index,
    }
}

const pageEndingAt = (index: number) => Array.from({ length: 50 }, (_, offset) => message(index - offset))

for (const phone of [false, true]) {
    test.describe(phone ? 'phone history' : 'desktop history', () => {
        test.use({ viewport: phone ? { width: 390, height: 844 } : { width: 1440, height: 900 }, hasTouch: phone })

        test('jump beyond 1,000 messages, read forward and return to the latest', async ({ page }) => {
            await signIn(page)
            const requests: string[] = []
            // The title adds a line and a gap above the target. If that lands
            // between the jump and the first measurement we can sample the
            // shifted row just before the resize observer corrects it.
            let showTitle!: () => void
            const metadata = new Promise<void>(resolve => { showTitle = resolve })
            await page.route('**/api/v1/previews*', async route => {
                await metadata
                await route.fulfill({ json: { title: 'History preview title' } })
            })
            await page.route('https://platform.twitter.com/**', route => route.fulfill({
                contentType: 'text/html', body: '<p>Post</p>',
            }))
            await page.route('**/api/v1/chat?*', async route => {
                const params = new URL(route.request().url()).searchParams
                const cursor = params.get('cursor_id')
                if (cursor) requests.push(cursor)
                const messages = params.has('q') ? (cursor ? [message(100)] : pageEndingAt(2900))
                    : params.get('around_id') === 'msg-100' ? [...pageEndingAt(125), message(75)]
                    : params.get('direction') === 'newer' ? pageEndingAt(175)
                    : pageEndingAt(3000)
                for (const row of messages) {
                    if (row.id === 'msg-99') row.content = 'https://x.com/example/status/123'
                }
                await route.fulfill({ json: messages })
            })
            await page.goto('/')
            await page.getByRole('button', { name: 'Chat' }).first().click()
            const scroll = page.getByTestId('chat-scroll')
            await expect(scroll.getByText('History entry 3000')).toBeInViewport()
            await page.getByTestId('chat-search-open').click()
            await page.getByTestId('chat-search').fill('entry')
            await page.getByRole('button', { name: 'Show earlier matches' }).click()
            await page.getByTestId('chat-search-result').filter({ hasText: 'History entry 100' }).click()
            await expect(scroll.getByText('History entry 100', { exact: true })).toBeInViewport()
            const target = scroll.locator('[data-message-id="msg-100"]')
            const position = (await target.boundingBox())!.y
            showTitle()
            await expect(scroll.getByText('History preview title', { exact: true })).toBeAttached()
            await expect.poll(async () => (await target.boundingBox())!.y).toBeCloseTo(position, 0)
            await scroll.locator('iframe').evaluate(element => { element.style.height = '180px' })
            await expect.poll(async () => (await target.boundingBox())!.y).toBeCloseTo(position, 0)
            expect(requests).toEqual(['msg-2851'])
            await scroll.evaluate(element => { element.scrollTop = element.scrollHeight })
            await expect(scroll.getByText('History entry 126')).toBeAttached()
            expect(requests).toEqual(['msg-2851', 'msg-125'])
            await page.getByRole('button', { name: 'Jump to latest' }).click()
            await expect(scroll.getByText('History entry 3000')).toBeInViewport()
        })

        test('a fast drag during a prepend and delayed preview growth keep the visible message in place', async ({ page }) => {
            await signIn(page)
            let finish!: () => void
            const pending = new Promise<void>(resolve => { finish = resolve })
            await page.route('**/api/v1/chat?*', async route => {
                const older = new URL(route.request().url()).searchParams.has('cursor_id')
                if (older) await pending
                await route.fulfill({ json: pageEndingAt(older ? 49 : 99) })
            })
            await page.route('**/api/v1/previews*', route => route.fulfill({ json: { title: 'The post' } }))
            await page.route('https://platform.twitter.com/**', route => route.fulfill({
                contentType: 'text/html', body: '<p>Post</p>',
            }))
            await page.goto('/')
            await page.getByRole('button', { name: 'Chat' }).first().click()
            const scroll = page.getByTestId('chat-scroll')
            await expect(scroll.getByText('History entry 99')).toBeInViewport()
            await scroll.evaluate(element => { element.scrollTop = 30 })
            await expect(scroll.getByText('Loading earlier messages…')).toBeVisible()
            await scroll.evaluate(element => { element.scrollTop = 320 })
            const visible = scroll.locator('[data-message-id="msg-57"]')
            const position = (await visible.boundingBox())!.y
            finish()
            const frame = scroll.locator('iframe')
            await expect(frame).toHaveCount(1)
            const viewport = (await scroll.boundingBox())!
            const player = (await frame.boundingBox())!
            expect(player.x + player.width / 2).toBeCloseTo(viewport.x + viewport.width / 2, 0)
            await expect.poll(async () => (await visible.boundingBox())!.y).toBeCloseTo(position, 0)
            await frame.evaluate(element => { element.style.height = '950px' })
            await expect.poll(async () => (await visible.boundingBox())!.y).toBeCloseTo(position, 0)
            expect((await frame.boundingBox())!.y + 950).toBeLessThan((await visible.boundingBox())!.y)
        })
    })
}
