import { describe, it, expect, vi, beforeEach } from 'vitest'
import { createSignal } from 'solid-js'
import { render, screen } from '@solidjs/testing-library'
import userEvent from '@testing-library/user-event'
import { Feed, EMPTY_FEED_FILTERS } from './Feed'
import { UIProvider } from '../ui'
import { setPref, resetPrefs } from '../prefs'
import type { Moment, Tag } from '../api'

const tags: Tag[] = [{ id: 't1', name: 'work', color: '#3b82f6', created_at: '', updated_at: '' }]

const moment: Moment = {
    id: 'm1',
    title: 'A moment',
    content: '',
    timestamp: '2026-01-01T00:00:00Z',
    tag_ids: ['t1'],
} as Moment

// jsdom ships no matchMedia, and Feed asks for the viewport on mount.
window.matchMedia = ((q: string) => ({
    matches: true,
    media: q,
    addEventListener: () => {},
    removeEventListener: () => {},
})) as unknown as typeof window.matchMedia

function setup(withHandler = true, currentTags = () => tags) {
    const onToggleTag = vi.fn()
    const onOpenMoment = vi.fn()
    const onEditMoment = vi.fn()
    render(() => (
        <UIProvider>
            <Feed
                moments={[moment]}
                pinnedMoments={[]}
                tags={currentTags()}
                archives={[]}
                selectedTagIds={[]}
                loading={false}
                loadingMore={false}
                hasMore={false}
                searchQuery=""
                filters={{ ...EMPTY_FEED_FILTERS }}
                onChangeFilters={() => {}}
                canPin={false}
                canEditMoment={() => true}
                canDeleteMoment={() => false}
                onSearch={() => {}}
                onCreateMoment={() => {}}
                onEditMoment={onEditMoment}
                onOpenMoment={onOpenMoment}
                onDeleteMoment={() => {}}
                onTogglePin={() => {}}
                onLoadMore={() => {}}
                onToggleTag={withHandler ? onToggleTag : undefined}
                canCreate={false}
                showComposer={false}
            />
        </UIProvider>
    ))
    return { onToggleTag, onOpenMoment, onEditMoment }
}

describe('Feed Moment actions', () => {
    beforeEach(() => resetPrefs())

    for (const view of ['list', 'grid'] as const) {
        it(`opens the reader without entering the editor in ${view} view`, async () => {
            setPref('feedView', view)
            const { onOpenMoment, onEditMoment } = setup()
            await userEvent.click(screen.getByRole('button', { name: 'Expand Moment' }))
            expect(onOpenMoment).toHaveBeenCalledWith(moment.id)
            expect(onEditMoment).not.toHaveBeenCalled()
            await userEvent.click(view === 'grid' ? screen.getByText(moment.title) : screen.getByRole('button', { name: 'Edit Moment' }))
            expect(onEditMoment).toHaveBeenCalledWith(moment)
            await userEvent.click(screen.getByRole('button', { name: 'Select Moments' }))
            expect(screen.queryByRole('button', { name: 'Expand Moment' })).toBeNull()
        })

        it(`updates late, renamed and deleted Tags on an unchanged ${view} Moment`, async () => {
            setPref('feedView', view)
            const [current, setCurrent] = createSignal<Tag[]>([])
            const { onToggleTag } = setup(true, current)
            expect(screen.queryByText('#work')).toBeNull()
            setCurrent(tags)
            expect(screen.getByText('#work')).toBeInTheDocument()
            setCurrent([{ ...tags[0], name: 'projects', color: '#123456' }])
            expect(screen.queryByText('#work')).toBeNull()
            const chip = screen.getByText('#projects')
            expect(chip).toHaveStyle({ backgroundColor: '#123456' })
            await userEvent.click(chip)
            expect(onToggleTag).toHaveBeenCalledWith('t1')
            setCurrent([])
            expect(screen.queryByText('#projects')).toBeNull()
        })
    }

    it('toggles the filter when a tag on a card is clicked', async () => {
        const { onToggleTag } = setup()
        await userEvent.click(screen.getByText('#work'))
        expect(onToggleTag).toHaveBeenCalledWith('t1')
    })

    it('is inert while the pref is off', async () => {
        const { onToggleTag } = setup()
        setPref('clickableMomentTags', false)
        await userEvent.click(screen.getByText('#work'))
        expect(onToggleTag).not.toHaveBeenCalled()
    })
})
