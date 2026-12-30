import { render, screen, waitFor } from '@solidjs/testing-library'
import { createSignal } from 'solid-js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { api, type SelectedMoment } from '../api'
import { UIProvider } from '../ui'
import { createMomentSelection } from './MomentSelection'

const moments = ['a', 'b', 'c', 'd'].map(id => ({ id, title: id, author_id: id }))
const tags = [{ id: 'work', name: 'Work', color: '#abcdef', created_at: '', updated_at: '' }]

function setup() {
    let selection!: ReturnType<typeof createMomentSelection>
    const [query, setQuery] = createSignal('initial')
    const Panel = () => {
        selection = createMomentSelection({
            get selectionFilters() { return { q: query() } },
            canEditMoment: moment => moment.author_id !== 'b',
            tags,
        }, () => moments)
        return <selection.Toolbar />
    }
    render(() => <UIProvider><Panel /></UIProvider>)
    selection.start(moments[0])
    return { selection, setQuery }
}

describe('Moment selection', () => {
    afterEach(() => vi.restoreAllMocks())

    it('extends the range in both directions, and keeps read-only Moments out of Tag writes', async () => {
        const apply = vi.spyOn(api, 'applyMomentTags').mockResolvedValue({ changes: [] })
        const { selection } = setup()
        selection.toggle(moments[2], true)
        expect([...selection.selected().keys()]).toEqual(['a', 'b', 'c'])
        selection.toggle(moments[3], false)
        selection.toggle(moments[1], true)
        expect(selection.selected().size).toBe(4)
        const drop = (moment: SelectedMoment) => selection.dropHandlers(moment).onDrop({
            dataTransfer: { getData: (format: string) => format === 'application/x-athena-tag' ? 'work' : '' },
            preventDefault: vi.fn(),
        } as unknown as DragEvent)
        drop(moments[1])
        expect(apply).not.toHaveBeenCalled()
        drop(moments[2])
        await waitFor(() => expect(apply).toHaveBeenCalledWith(['a', 'c', 'd'], ['work'], false))
    })

    it('ignores late select-all results for a previous query', async () => {
        let resolve!: (moments: SelectedMoment[]) => void
        const pending = new Promise<SelectedMoment[]>(done => { resolve = done })
        const selectAll = vi.spyOn(api, 'selectMoments').mockReturnValue(pending)
        const { selection, setQuery } = setup()
        screen.getByText('Select all results').click()
        expect(selectAll).toHaveBeenCalledWith({ q: 'initial' })
        setQuery('different')
        resolve(moments)
        await pending
        expect(selection.selected().size).toBe(0)
    })

    it('keeps Undo reachable outside the Feed until the last Tag changes are reverted', async () => {
        const changes = [{ moment_id: 'a', tag_id: 'work', added: true }]
        vi.spyOn(api, 'applyMomentTags').mockResolvedValue({ changes })
        const undo = vi.spyOn(api, 'undoMomentTags').mockResolvedValue({ changes: [] })
        const { selection, setQuery } = setup()
        selection.dropHandlers(moments[0]).onDrop({
            dataTransfer: { getData: () => 'work' },
            preventDefault: vi.fn(),
        } as unknown as DragEvent)
        const status = await screen.findByRole('status', { name: 'Tag changes' })
        expect(status.classList.contains('fixed')).toBe(true)
        expect(selection.active()).toBe(false)
        setQuery('a different filter')
        screen.getByRole('button', { name: 'Undo' }).click()
        expect(undo).toHaveBeenCalledWith(changes)
        await waitFor(() => expect(document.body.contains(status)).toBe(false))
    })
})
