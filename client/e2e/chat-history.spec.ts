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
            await expect.poll(async () => (await visible.boundingBox())!.y).toBeCloseTo(position, 0)
            await frame.evaluate(element => { element.style.height = '950px' })
            await expect.poll(async () => (await visible.boundingBox())!.y).toBeCloseTo(position, 0)
            expect((await frame.boundingBox())!.y + 950).toBeLessThan((await visible.boundingBox())!.y)
        })
    })
}
