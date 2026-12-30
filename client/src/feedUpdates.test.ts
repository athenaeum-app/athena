import { describe, expect, it } from 'vitest'
import type { Event, Moment } from './api'
import { feedChanges, reconcileMoments } from './feedUpdates'

function row(id: string): Moment {
    return {
        id, title: id, content: 'body', archive_id: 'work', timestamp: '2026-05-11',
        tag_ids: ['important'], updated_at: '2026-05-11', created_at: '2026-05-11', is_legacy: false,
    }
}

function change(type: string, moment: Moment): Event {
    return { type, target_id: moment.id, payload: JSON.stringify(moment) } as Event
}

describe('Feed updates', () => {
    it('keeps unchanged identities across a refresh, including pinned rows', () => {
        const old = Array.from({ length: 500 }, (_, index) => row(String(index)))
        const fresh = structuredClone(old)
        expect(reconcileMoments(old, fresh)).toBe(old)
        fresh[120].tag_ids = []
        fresh[220].archive_id = 'home'
        fresh[320].pinned = true
        const next = reconcileMoments(old, fresh)
        expect(next.filter((moment, index) => moment !== old[index]).map(moment => moment.id)).toEqual(['120', '220', '320'])
    })

    it('applies only the latest edit and never adds unloaded or deleted rows to either list', () => {
        const active = row('active')
        const untouched = row('same')
        const updates = Array.from({ length: 96 }, (_, index) => change('MOMENT_UPDATED', { ...active, content: String(index) }))
        const batch = feedChanges([
            ...updates, change('MOMENT_UPDATED', row('older')), change('MOMENT_CREATED', row('new')),
            change('MOMENT_CREATED', row('gone')), change('MOMENT_DELETED', row('gone')),
        ])
        expect(batch.patch([active, untouched])).toEqual([row('new'), { ...active, content: '95' }, untouched])
        const pins = batch.patch([active, untouched], true)
        expect(pins).toHaveLength(2)
        expect(pins[0].content).toBe('95')
        expect(pins[1]).toBe(untouched)
        expect(batch.patch(pins, true)).toBe(pins)
    })

    it('folds repeated bulk edits, pins and Tag changes into collection invalidations', () => {
        const updates = Array.from({ length: 95 }, () => change('MOMENT_TAGS_CHANGED', row('target')))
        const batch = feedChanges([...updates, change('MOMENT_PINNED', row('pin')), change('TAG_DELETED', row('removed'))])
        expect(batch).toMatchObject({ reload: true, tags: true, pins: true })
        expect([...batch.removedTags]).toEqual(['removed'])
    })
})
