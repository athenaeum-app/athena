import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@solidjs/testing-library'
import userEvent from '@testing-library/user-event'
import { TagBar } from './TagBar'
import { api, type Tag } from '../api'

const tags: Tag[] = [
    { id: 't1', name: 'work', color: '#3b82f6', created_at: '', updated_at: '' },
    { id: 't2', name: 'idea', color: '#22c55e', created_at: '', updated_at: '' },
]

function setup(overrides: Partial<Parameters<typeof TagBar>[0]> = {}) {
    const onToggleTag = vi.fn()
    const onClear = vi.fn()
    const onDeleteTag = vi.fn()
    const props = {
        tags,
        selectedTagIds: [] as string[],
        onToggleTag,
        onClear,
        onDeleteTag,
        canManage: true,
        ...overrides,
    }
    render(() => <TagBar {...props} />)
    return { onToggleTag, onClear, onDeleteTag }
}

describe('TagBar', () => {
    it('offers a library-wide rename without changing filters or colliding with another tag', async () => {
        const facets = vi.spyOn(api, 'getTagFacets').mockResolvedValue({ counts: { t1: 7 } })
        const update = vi.spyOn(api, 'updateTag').mockResolvedValue(tags[0])
        try {
            const { onToggleTag } = setup()
            fireEvent.contextMenu(screen.getByText('#work'))
            expect(await screen.findByText('Changes apply to 7 Moments across the library.')).toBeInTheDocument()
            const name = screen.getByLabelText('Name')
            const save = screen.getByRole('button', { name: 'Save' })
            fireEvent.input(name, { target: { value: ' IDEA ' } })
            expect(save).toBeDisabled()
            fireEvent.input(name, { target: { value: ' Client work ' } })
            await userEvent.click(save)
            expect(update).toHaveBeenCalledWith('t1', 'Client work', undefined)
            expect(onToggleTag).not.toHaveBeenCalled()
        } finally {
            facets.mockRestore()
            update.mockRestore()
        }
    })

    it('keeps management controls hidden without permission', () => {
        setup({ canManage: false })
        fireEvent.contextMenu(screen.getByText('#work'))
        expect(screen.queryByLabelText('Name')).not.toBeInTheDocument()
        expect(screen.queryByLabelText('Edit Tag work')).not.toBeInTheDocument()
    })

    it('renders a button per tag', () => {
        setup()
        expect(screen.getByText('#work')).toBeInTheDocument()
        expect(screen.getByText('#idea')).toBeInTheDocument()
    })

    it('calls onToggleTag when a tag is clicked', async () => {
        const { onToggleTag } = setup()
        await userEvent.click(screen.getByText('#work'))
        expect(onToggleTag).toHaveBeenCalledWith('t1')
    })

    it('shows a Clear button only when tags are selected', () => {
        const { onClear } = setup({ selectedTagIds: ['t1'] })
        const clear = screen.getByText('Clear')
        fireEvent.click(clear)
        expect(onClear).toHaveBeenCalled()
    })

    it('hides Clear when nothing is selected', () => {
        setup({ selectedTagIds: [] })
        expect(screen.queryByText('Clear')).not.toBeInTheDocument()
    })

    // Tags are created in the moment composer, attached to the moment being
    // written, so the filter bar offers no way to make one. A tag created here
    // belonged to nothing, and once the bar started hiding tags with no moments
    // it vanished the instant it was created.
    it('offers no way to create a tag', () => {
        setup()
        expect(screen.queryByText('New')).not.toBeInTheDocument()
        expect(screen.queryByPlaceholderText('Tag name')).not.toBeInTheDocument()
    })

    // Filtering is AND, so a tag outside the facet set would empty the feed.
    it('keeps a selected tag visible even when it falls outside the facet set', () => {
        setup({ availableTagIds: new Set(['t1']), selectedTagIds: ['t2'] })
        expect(screen.getByText('#work')).toBeInTheDocument()
        expect(screen.getByText('#idea')).toBeInTheDocument()
    })

    it('hides an unavailable tag that is not selected', () => {
        setup({ availableTagIds: new Set(['t1']) })
        expect(screen.getByText('#work')).toBeInTheDocument()
        expect(screen.queryByText('#idea')).not.toBeInTheDocument()
    })

    // null means the facet response has not arrived; blanking the bar on every
    // cold load would be worse than briefly offering a dead end.
    it('shows every tag until the facet answer arrives', () => {
        setup({ availableTagIds: null })
        expect(screen.getByText('#work')).toBeInTheDocument()
        expect(screen.getByText('#idea')).toBeInTheDocument()
    })
})
