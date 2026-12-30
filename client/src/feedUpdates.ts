import type { Event, Moment } from './api'

// Solid's For uses object identity. A new JSON response should not reset
// every unchanged video, Embed and rich body in the Feed.
export function reconcileMoments(previous: Moment[], incoming: Moment[]): Moment[] {
    const byId = new Map(previous.map(moment => [moment.id, moment]))
    let changed = previous.length !== incoming.length
    const result = incoming.map((moment, index) => {
        const old = byId.get(moment.id)
        // Deleting a Tag cascades through the join table without changing
        // the Moment timestamp. Pin state can also change independently.
        const keep = old && old.updated_at === moment.updated_at && old.pinned === moment.pinned &&
            old.archive_id === moment.archive_id && old.title === moment.title && old.content === moment.content &&
            old.author_id === moment.author_id && old.timestamp === moment.timestamp && old.is_legacy === moment.is_legacy &&
            (old.tag_ids?.length ?? 0) === (moment.tag_ids?.length ?? 0) &&
            !old.tag_ids?.some((id, position) => id !== moment.tag_ids?.[position])
        const row = keep ? old : moment
        if (row !== previous[index]) changed = true
        return row
    })
    return changed ? result : previous
}

// A poll can contain many edits to the same entity. Publish each list once
// and refetch each affected collection at most once per batch.
export function feedChanges(events: Event[]) {
    const rows = new Map<string, Moment | null>()
    const created = new Set<string>()
    const removedTags = new Set<string>()
    const removedArchives = new Set<string>()
    let pins = false
    let tags = false
    let archives = false
    let permissions = false
    let directory = false
    let reload = false
    for (const event of events) {
        const type = event.type
        if (type === 'MOMENT_CREATED' || type === 'MOMENT_UPDATED' || type === 'MOMENT_PINNED') {
            const moment = JSON.parse(event.payload!) as Moment
            if (type === 'MOMENT_CREATED') created.add(moment.id)
            if (type === 'MOMENT_PINNED') pins = true
            rows.set(moment.id, moment)
        } else if (type === 'MOMENT_DELETED') {
            rows.set(event.target_id, null)
        } else if (type === 'MOMENT_TAGS_CHANGED') {
            reload = true
            pins = true
        } else if (type.startsWith('ARCHIVE_')) {
            archives = true
            if (type === 'ARCHIVE_DELETED') {
                removedArchives.add(event.target_id)
                reload = true
                pins = true
            }
        } else if (type.startsWith('TAG_')) {
            tags = true
            if (type === 'TAG_DELETED') removedTags.add(event.target_id)
        } else if (type.startsWith('ROLE_') || type === 'USER_ROLES_UPDATED') {
            permissions = true
        } else if (type === 'USER_UPDATED') {
            directory = true
        }
    }
    const patch = (previous: Moment[], pinned = false) => {
        if (!rows.size) return previous
        const additions = pinned ? new Set<string>() : new Set(created)
        const result: Moment[] = []
        for (const moment of previous) {
            additions.delete(moment.id)
            const update = rows.get(moment.id)
            if (update === null) continue
            result.push(update ?? moment)
        }
        const front: Moment[] = []
        for (const id of additions) {
            const moment = rows.get(id)
            if (moment) front.push(moment)
        }
        return reconcileMoments(previous, front.length ? front.reverse().concat(result) : result)
    }
    return { patch, pins, tags, archives, permissions, directory, reload, removedTags, removedArchives, hasRows: !!rows.size }
}
