import { test, expect, type Page } from '@playwright/test'

async function seed(page: Page, suffix: string) {
    const request = page.request
    const setup = await (await request.get('/api/v1/setup')).json()
    const session = await request.post(setup.needs_setup ? '/api/v1/auth/register' : '/api/v1/auth/login', {
        data: { username: 'owner', password: 'password123', stay_logged_in: true },
    })
    expect(session.ok()).toBeTruthy()
    const create = async (resource: string, data: object): Promise<string> => {
        const response = await request.post('/api/v1/' + resource, { data })
        expect(response.ok()).toBeTruthy()
        return (await response.json()).id
    }
    const archive = await create('archives', { name: 'Selection ' + suffix })
    const tagName = 'selection' + suffix
    const tag = await create('tags', { name: tagName, color: '#386370' })
    const ids: string[] = []
    for (let i = 0; i < 3; i++) {
        ids.push(await create('moments', {
            title: `Gather${suffix} ${i}`, content: 'Selection test', archive_id: archive, tag_ids: i === 0 ? [tag] : [],
        }))
    }
    await page.goto('/')
    const memberships = async () => Promise.all(ids.map(async id => {
        const moment = await (await request.get('/api/v1/moments/' + id)).json()
        return moment.tag_ids?.includes(tag) ?? false
    }))
    return { ids, tagName, memberships }
}

test.describe('Dragging Tags in the Feed', () => {
    test.use({ viewport: { width: 1440, height: 900 } })

    test('expand opens the reader from list and grid without entering the editor', async ({ page }) => {
        const { ids } = await seed(page, 'expand')
        const card = page.locator(`[data-moment-id="${ids[2]}"]`).first()
        for (const grid of [false, true]) {
            if (grid) await page.getByTitle('Switch to grid view').click()
            const expand = card.getByRole('button', { name: 'Expand Moment' })
            await expect(expand).toBeVisible()
            const bounds = (await card.boundingBox())!
            const button = (await expand.boundingBox())!
            expect(button.y - bounds.y).toBeLessThan(22)
            expect(bounds.x + bounds.width - button.x - button.width).toBeLessThan(22)
            await expand.click()
            await expect(page.getByRole('heading', { level: 1, name: 'Gatherexpand 2' })).toBeVisible()
            await expect(page.getByRole('heading', { name: 'Edit Moment' })).toHaveCount(0)
            await page.getByRole('group', { name: 'Moment actions' }).getByTitle('Close').click()
        }
    })

    test('drop onto a selection and gather all search results in a new Canvas', async ({ page }) => {
        const { ids, tagName, memberships } = await seed(page, 'drop')
        const card = (index: number) => page.locator(`[data-moment-id="${ids[index]}"]`).first()
        await page.getByTitle('Switch to grid view').click()
        await page.getByRole('button', { name: 'Select Moments' }).click()
        await card(1).click()
        await card(2).click()
        const tag = page.getByTestId('tag-bar').locator('button[draggable=true]').filter({ hasText: tagName })
        await tag.dragTo(card(1))
        await expect(page.getByRole('button', { name: 'Undo', exact: true })).toBeVisible()
        expect(await memberships()).toEqual([true, true, true])
        await page.getByRole('button', { name: 'Search Moments' }).click()
        await page.getByPlaceholder('Search Moments').fill('Gatherdrop')
        await page.getByRole('button', { name: 'Select Moments', exact: true }).click()
        await expect(page.getByText('Results for: Gatherdrop')).toBeVisible()
        await page.getByRole('button', { name: 'Select all results' }).click()
        await expect(page.getByText('3 selected', { exact: true })).toBeVisible()
        await page.getByRole('button', { name: 'Add to Canvas', exact: true }).click()
        const create = page.getByRole('button', { name: 'New Canvas', exact: true })
        await expect(create).toBeEnabled()
        await expect(create).toHaveCSS('cursor', 'pointer')
        await create.click()
        await expect(page.getByTestId('canvas-surface').locator('[data-node-kind="moment-ref"]')).toHaveCount(3)
    })
})

for (const mobile of [false, true]) {
    const suffix = mobile ? 'phone' : 'desktop'
    test.describe('Selecting Moments on ' + suffix, () => {
        test.use({ viewport: mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 }, hasTouch: mobile })

        test('edit Tags on multiple Moments and undo only changed memberships', async ({ page }) => {
            const { ids, tagName, memberships } = await seed(page, suffix)
            const card = (index: number) => page.locator(`[data-moment-id="${ids[index]}"]`).first()
            await expect(page.getByText(`Gather${suffix} 2`, { exact: true }).first()).toBeVisible()
            if (mobile) {
                await page.getByRole('button', { name: 'Select Moments' }).tap()
                await card(2).tap()
                await card(1).tap()
                await card(0).tap()
            } else {
                await page.getByTitle('Switch to grid view').click()
                await page.getByRole('button', { name: 'Select Moments' }).click()
                await card(2).click()
                await card(0).click({ modifiers: ['Shift'] })
            }
            await expect(page.getByText('3 selected', { exact: true })).toBeVisible()
            await page.getByRole('button', { name: 'Edit Tags', exact: true }).click()
            await page.getByRole('checkbox', { name: tagName, exact: true }).check()
            await page.getByRole('button', { name: 'Add Tags', exact: true }).click()
            const confirmation = page.getByRole('status', { name: 'Tag changes' })
            await expect(confirmation).toHaveCSS('position', 'fixed')
            await expect(confirmation).toContainText('Updated Tags on 2 Moments.')
            const undo = confirmation.getByRole('button', { name: 'Undo', exact: true })
            await expect(undo).toBeInViewport({ ratio: 1 })
            expect(await memberships()).toEqual([true, true, true])
            await undo.click()
            await expect(undo).toHaveCount(0)
            expect(await memberships()).toEqual([true, false, false])
        })
    })
}
