import { batch, createSignal } from 'solid-js'
import { api, type ChatMessage } from './api'

// One poll of the newest chat messages, shared by every surface that shows
// them: the panel's scrollback and the Menu column's preview widget.
//
// They used to poll separately on their own five-second timers. Two timers
// started at different moments never line up, so the preview sat up to a full
// cycle behind the panel beside it, showing the message before the one you
// had just sent. It also meant two requests for the same rows.
//
// The panel still owns its scrollback (older pages, grouping, scroll
// position); this owns only the newest window and who is currently watching
// it. A surface that mutates chat writes the change here as well, so the
// preview reflects a send or a delete on the same frame rather than on the
// next poll.

// How many messages one page of chat is: the newest window this polls, the
// page ChatPanel pulls per scroll upward, and the server's own default. The
// preview reads the tail of the same window rather than asking for a shorter
// one of its own, so the two never disagree about what the latest message is.
// The server clamps `limit` to 500.
export const CHAT_PAGE_SIZE = 50
const POLL_MS = 5000

// Oldest first, the order both readers render in.
const [recentChat, setRecentChat] = createSignal<ChatMessage[]>([])
// False until the first fetch settles, so a reader can tell "no messages yet"
// from "not asked yet" without a loading flag of its own.
const [chatFeedLoaded, setChatFeedLoaded] = createSignal(false)

export { recentChat, chatFeedLoaded }

// Preserve the identity of anything that did not actually change. Every poll
// returns brand-new objects even for untouched rows, and handing <For> a new
// reference per message per cycle rebuilds the whole visible list every five
// seconds: flicker, lost hover state, replayed animations.
// Whether two copies of a message say the same thing, and so whether the older
// object can be kept. Exported because the panel merges its own scrollback the
// same way and the two answers must not drift apart.
//
// The reply line counts as part of the message: editing what a reply answers
// changes nothing on the reply's own row, so comparing content and updated_at
// alone would keep a stale preview of it forever.
export const sameChatMessage = (a: ChatMessage, b: ChatMessage): boolean =>
    a.content === b.content &&
    a.updated_at === b.updated_at &&
    a.reply_to?.content === b.reply_to?.content &&
    a.reply_to?.deleted === b.reply_to?.deleted

const merge = (prev: ChatMessage[], fresh: ChatMessage[]): ChatMessage[] =>
    fresh.map((msg) => {
        const existing = prev.find((m) => m.id === msg.id)
        return existing && sameChatMessage(existing, msg) ? existing : msg
    })

// Concurrent callers (a second subscriber mounting mid-poll) share one request
// rather than racing two responses into the same signal.
let inFlight: Promise<void> | null = null
let revision = 0

export function refreshChatFeed(): Promise<void> {
    if (inFlight) return inFlight
    const startedAt = revision
    inFlight = api
        .listChat({ limit: CHAT_PAGE_SIZE })
        .then((msgs) => {
            // A poll started before a local write can finish after it.
            if (revision !== startedAt) return
            batch(() => {
                setRecentChat((prev) => merge(prev, msgs.reverse()))
                // The poll may have seen the insert before the POST response
                // arrived, or after that response got lost.
                setOutgoing((rows) => rows.filter((row) => !msgs.some((msg) => msg.id === row.id && msg.author_id === row.author_id)))
            })
        })
        .catch(() => {
            /* polling is best-effort; the next cycle tries again */
        })
        .finally(() => {
            setChatFeedLoaded(true)
            inFlight = null
        })
    return inFlight
}

// An optimistic local change (a send, an edit, a delete), applied to the shared
// window so every reader shows it at once. The next poll reconciles it against
// the server; a failed mutation should call refreshChatFeed() to undo it.
export function mutateChatFeed(fn: (msgs: ChatMessage[]) => ChatMessage[]): void {
    revision++
    setRecentChat((prev) => fn(prev))
}

// Local rows must never become pagination cursors. Keep them beside the
// server window so closing and reopening Chat cannot lose a failed reply.
export interface OutgoingMessage extends ChatMessage {
    author_id: string
    delivery: 'sending' | 'failed'
}
const [outgoing, setOutgoing] = createSignal<OutgoingMessage[]>([])
export const outgoingChat = (authorId: string | undefined) => outgoing().filter((row) => row.author_id === authorId)

// Plain HTTP libraries do not have randomUUID. getRandomValues works there.
const messageId = () => {
    const bytes = crypto.getRandomValues(new Uint8Array(16))
    bytes[6] = (bytes[6] & 15) | 64
    bytes[8] = (bytes[8] & 63) | 128
    return Array.from(bytes, (byte, index) => ([4, 6, 8, 10].includes(index) ? '-' : '') + byte.toString(16).padStart(2, '0')).join('')
}

export function queueChat(authorId: string, content: string, parent?: ChatMessage | null): void {
    const now = new Date().toISOString()
    const row: OutgoingMessage = {
        id: messageId(), author_id: authorId, content, is_legacy: false,
        created_at: now, updated_at: now, delivery: 'sending',
        reply_to_id: parent?.id,
        reply_to: parent ? {
            id: parent.id, author_id: parent.author_id, display_name: parent.display_name,
            content: parent.content, deleted: false,
        } : undefined,
    }
    setOutgoing((previous) => [...previous, row])
    deliver(row)
}

export function dismissChat(row: OutgoingMessage): void {
    setOutgoing((previous) => previous.filter((item) => item !== row))
}

export function retryChat(row: OutgoingMessage): void {
    if (row.delivery !== 'failed' || !outgoing().includes(row)) return
    const retry: OutgoingMessage = { ...row, delivery: 'sending' }
    setOutgoing((previous) => previous.map((item) => item === row ? retry : item))
    deliver(retry)
}

// Preserve the order of quick successive sends. Never retry automatically:
// the server may have committed even when the response was interrupted.
let sending = Promise.resolve()
function deliver(row: OutgoingMessage) {
    sending = sending.then(async () => {
        if (!outgoing().includes(row)) return
        try {
            const saved = await api.sendChat(row.content, row.reply_to_id, row.id, row.author_id)
            if (!outgoing().includes(row)) return
            batch(() => {
                dismissChat(row)
                mutateChatFeed((previous) => [...previous, saved].slice(-CHAT_PAGE_SIZE))
            })
        } catch {
            setOutgoing((previous) => previous.map((item) => item === row ? { ...item, delivery: 'failed' } : item))
        }
    })
}

let watchers = 0
let timer: ReturnType<typeof setInterval> | undefined

// Poll only while something is on screen to see it. Returns the unsubscribe.
export function watchChatFeed(): () => void {
    watchers++
    if (watchers === 1) timer = setInterval(refreshChatFeed, POLL_MS)
    void refreshChatFeed()
    return () => {
        watchers--
        if (watchers === 0 && timer) {
            clearInterval(timer)
            timer = undefined
        }
    }
}
