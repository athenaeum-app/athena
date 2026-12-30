import { createSignal, createMemo, createEffect, on, For, onMount, onCleanup, Show, type Component } from 'solid-js'
import { api, type ChatMessage } from '../api'
import { loadUsers, userName } from '../users'
import {
    recentChat, watchChatFeed, refreshChatFeed, mutateChatFeed, sameChatMessage, CHAT_PAGE_SIZE,
    outgoingChat, queueChat, dismissChat, retryChat, type OutgoingMessage,
} from '../chatFeed'
import { keybinds, matchEvent } from '../keybinds'
import { formatTime, formatDayHeading, formatNumericDateTime } from '../format'
import { useAuth } from '../auth'
import { hasPermission } from '../permissions'
import { useUI } from '../ui'
import { MomentBody, stripEmbedTokens } from './MomentBody'
import { LinkPreviewList } from './LinkPreview'
import { Editor, type EditorHandle } from './Editor'
import { createLongPress } from '../longPress'
import { copyText } from '../clipboard'

// The chat surface (header, scrollback and composer) factored out of
// ChatModal so it can be reused two ways:
//  - inside ChatModal (mobile / on-demand), wrapped in a modal frame;
//  - docked in the desktop Menu column as a rich-menu widget.
// All chat state/behaviour (paging, polling, edit/delete) lives here; the
// callers only supply embed click-through handlers and an optional close.

interface ChatPanelProps {
    initialMessageId?: string
    // Embed click-through (ADR-0015).
    onOpenMoment?: (id: string) => void
    onOpenTodo?: (id: string) => void
    onOpenCanvas?: (id: string) => void
    onOpenProject?: (id: string) => void
    onOpenDoc?: (id: string, projectId: string) => void
    // When provided, a close button appears in the header (modal use).
    onClose?: () => void
    // Whether this panel claims the global Focus search shortcut for its own
    // search box. On for the modal, which is the surface you are looking at
    // when you press it; off for the docked widget, where the shortcut still
    // belongs to the feed behind it.
    hotkeys?: boolean
    // Extra classes for the root (frame/rounding differs per host).
    class?: string
}

// Discord's grouping: same-author messages share one header while they stay in
// the same local calendar minute, and a new minute starts a fresh header even
// though the author has not changed, because the time is the point of the
// header. A new day always starts a header and a divider.
interface GroupedMessage {
    msg: ChatMessage | OutgoingMessage
    showHeader: boolean
    // The day's heading on the first message of that day, null on every other.
    dayHeading: string | null
}

const localDay = (date: Date) => `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`

const sameLocalMinute = (a: Date, b: Date) =>
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate() &&
    a.getHours() === b.getHours() &&
    a.getMinutes() === b.getMinutes()

const isToday = (input: string | number | Date) => {
    const date = input instanceof Date ? input : new Date(input)
    return localDay(date) === localDay(new Date())
}

// An attachment as written in the content: `![kettle.png](/api/v1/assets/...)`
// for a picture, the same without the bang for a file.
const ATTACHMENT = /!?\[([^\]]*)\]\(\/api\/v1\/assets\/[0-9a-fA-F-]{6,}\)/g

// A message as the single line a reply draws above itself, and the composer
// shows while one is being written.
//
// Embed tokens go, because MomentBody splits them out of the text wherever they
// sit and a card is not a line. An attachment becomes its own name instead of
// the markdown that fetches it: a preview reading `![kettle.png](/api/v1/...)`
// says less than the picture it stands in for. Newlines collapse, since the
// line is one line however many the message was.
export function previewLine(content: string): string {
    const flattened = stripEmbedTokens(content)
        .replace(ATTACHMENT, (_match, label: string) => label || 'Attachment')
        .replace(/\s+/g, ' ')
        .trim()
    // What is left is a message that was nothing but embed tokens. It is still
    // a message somebody is answering, so it says the one word it is.
    return flattened || 'Embed'
}

// A message counts as edited when its updated_at moved meaningfully past its
// created_at (both are equal on insert).
const wasEdited = (msg: ChatMessage) =>
    !msg.is_legacy && new Date(msg.updated_at).getTime() - new Date(msg.created_at).getTime() > 1000

// The inline edit box was a fixed two rows, which is cramped on a desktop
// window for anything longer than a sentence: you edit a paragraph through a
// slot barely taller than the message you are replacing. Size it to the draft
// instead, from a comfortable floor up to a cap so editing a very long message
// cannot swallow the whole scrollback.
const EDIT_MIN_HEIGHT = 112
const EDIT_MAX_HEIGHT = 420

const fitEditBox = (el: HTMLTextAreaElement) => {
    // Collapse first, or scrollHeight only ever reports the current height and
    // the box can grow but never shrink back.
    el.style.height = 'auto'
    el.style.height = `${Math.min(Math.max(el.scrollHeight, EDIT_MIN_HEIGHT), EDIT_MAX_HEIGHT)}px`
}

export const ChatPanel: Component<ChatPanelProps> = (props) => {
    const auth = useAuth()
    const ui = useUI()
    const [messages, setMessages] = createSignal<ChatMessage[]>([])
    const [loading, setLoading] = createSignal(true)
    // Infinite scroll upward: whether older history remains, and whether a
    // page of it is currently loading.
    const [loadingOlder, setLoadingOlder] = createSignal(false)
    const [hasMoreOlder, setHasMoreOlder] = createSignal(false)
    const [hasNewer, setHasNewer] = createSignal(false)
    let loadingNewer = false
    let windowVersion = 0
    let jumpRequest = 0
    const [editingId, setEditingId] = createSignal<string | null>(null)
    const [editDraft, setEditDraft] = createSignal('')
    // Search over the whole history, server-side (see api.listChat's `q`).
    // Open is separate from the query so the box can be focused and empty:
    // that is the state the shortcut puts you in.
    const [searchOpen, setSearchOpen] = createSignal(false)
    const [query, setQuery] = createSignal('')
    const [results, setResults] = createSignal<ChatMessage[]>([])
    const [searching, setSearching] = createSignal(false)
    // The message a result jumped to, briefly highlighted so the eye can find
    // it in the scrollback it landed in.
    const [flashId, setFlashId] = createSignal<string | null>(null)
    // The message the composer is answering, if any. The message rather than
    // its id, because the bar over the composer says who wrote it and what it
    // said, and the panel need not still hold the row by the time it is sent.
    const [replyTo, setReplyTo] = createSignal<ChatMessage | null>(null)
    let searchInput: HTMLInputElement | undefined

    let scrollRef: HTMLDivElement | undefined
    let listRef: HTMLDivElement | undefined
    // Set right before we move the scrollbar ourselves, so the native 'scroll'
    // event that assignment triggers doesn't reach onScroll's isAtBottom()
    // check. That event fires asynchronously, not in the same tick, so
    // without this, content that grows the list in the gap (an image, an
    // embed, a link preview finishing after we scrolled) makes isAtBottom()
    // measure against a taller scrollHeight than the one we scrolled to. It
    // reads as "not at the bottom" and permanently turns stickToBottom off,
    // even though the user never touched the scrollbar.
    let ownScroll = false
    const scrollToBottom = () => {
        if (!scrollRef || !stickToBottom) return
        ownScroll = true
        scrollRef.scrollTop = scrollRef.scrollHeight
        requestAnimationFrame(() => {
            ownScroll = false
        })
    }
    // Treat "within 60px of the bottom" as pinned, so polls only auto-scroll
    // when the user is already reading the latest messages.
    const isAtBottom = () => {
        const el = scrollRef
        if (!el) return true
        return el.scrollHeight - el.scrollTop - el.clientHeight < 60
    }

    // Whether to keep the view glued to the newest message. Starts true so a
    // freshly opened chat opens at the bottom, and follows the user after that.
    //
    // A single scroll after loading is not enough: message bodies grow *after*
    // they are inserted (images decode, embeds resolve, link previews arrive),
    // so the one scroll landed at what was then the bottom and the content
    // pushed past it, which is why opening chat left you partway up the
    // scrollback. Re-pin whenever the content resizes instead.
    let stickToBottom = true
    let anchor: { id: string; offset: number; scrollTop: number } | undefined
    const rememberPosition = (target?: HTMLElement) => {
        if (!scrollRef || !listRef || stickToBottom) {
            anchor = undefined
            return
        }
        const top = scrollRef.getBoundingClientRect().top
        const middleOfView = top + scrollRef.clientHeight / 2
        const rows = listRef.children
        let low = 0
        let high = rows.length
        while (low < high) {
            const middle = (low + high) >>> 1
            if (rows[middle].getBoundingClientRect().bottom <= middleOfView) low = middle + 1
            else high = middle
        }
        while (low < rows.length && !rows[low].hasAttribute('data-message-id')) low++
        const row = target ?? rows[low] as HTMLElement | undefined
        anchor = row ? {
            id: row.dataset.messageId!, offset: row.getBoundingClientRect().top - top, scrollTop: scrollRef.scrollTop,
        } : undefined
    }

    const restorePosition = () => {
        if (!scrollRef || !listRef || !anchor || stickToBottom) return
        // A prepend can recreate the old first row when its day heading changes.
        const row = listRef.querySelector(`[data-message-id="${CSS.escape(anchor.id)}"]`)
        if (row) {
            const offset = row.getBoundingClientRect().top - scrollRef.getBoundingClientRect().top
            scrollRef.scrollTop += offset - anchor.offset
            anchor.scrollTop = scrollRef.scrollTop
        } else rememberPosition()
    }

    const myId = () => auth.user()?.id
    // Bits mirror server/internal/permissions. Authorship alone used to decide
    // this, so a member without the chat edit/delete flags was still offered
    // both on their own messages and only found out when the server refused.
    const perms = () => auth.user()?.permissions || 0
    const ownsMessage = (msg: ChatMessage) => !!msg.author_id && msg.author_id === myId()
    const canEdit = (msg: ChatMessage) => hasPermission(perms(), 10) && ownsMessage(msg) // EDIT_OWN_CHAT_MESSAGE
    // DELETE_ANY_CHAT_MESSAGE covers other people's messages too, which the
    // old authorship-only test could never express.
    const canDelete = (msg: ChatMessage) => hasPermission(perms(), 12) || (hasPermission(perms(), 11) && ownsMessage(msg))
    // SEND_CHAT_MESSAGE, bit 9.
    const canSend = () => hasPermission(perms(), 9)

    const loadMessages = async () => {
        const version = windowVersion
        setLoading(true)
        try {
            // The shared feed is what everyone else is already reading, so the
            // panel opens on the same window rather than fetching a second copy
            // of it.
            await refreshChatFeed()
            if (version !== windowVersion) return
            const msgs = recentChat()
            setHasMoreOlder(msgs.length === CHAT_PAGE_SIZE)
            setMessages(msgs)
            stickToBottom = true
            requestAnimationFrame(scrollToBottom)
        } finally {
            setLoading(false)
        }
    }

    // Pull the next older page when the user scrolls near the top, prepending
    // it while preserving the visual scroll position so the viewport doesn't
    // jump. Keyset cursor = the oldest message currently loaded.
    const loadOlder = async () => {
        const version = windowVersion
        if (loadingOlder() || !hasMoreOlder()) return
        const oldest = messages()[0]
        if (!oldest) return
        // Prepending grows the content, which is exactly what the re-pin
        // observer reacts to, and re-pinning here would yank the reader from
        // the history they scrolled up to read.
        stickToBottom = false
        setLoadingOlder(true)
        try {
            const batch = await api.listChat({
                limit: CHAT_PAGE_SIZE,
                cursor_ts: oldest.created_at,
                cursor_id: oldest.id,
            })
            if (version !== windowVersion) return
            setHasMoreOlder(batch.length === CHAT_PAGE_SIZE)
            if (batch.length > 0) {
                rememberPosition()
                const asc = batch.reverse()
                setMessages((prev) => [...asc, ...prev])
                restorePosition()
            }
        } catch (err) {
            console.error('Failed to load older chat:', err)
        } finally {
            if (version === windowVersion) setLoadingOlder(false)
        }
    }

    const resetWindow = () => {
        windowVersion++
        anchor = undefined
        setLoadingOlder(false)
        loadingNewer = false
    }
    onCleanup(() => { jumpRequest++; windowVersion++ })

    const latest = () => {
        jumpRequest++
        resetWindow()
        setHasNewer(false)
        setMessages(recentChat())
        setHasMoreOlder(recentChat().length >= CHAT_PAGE_SIZE)
        stickToBottom = true
        requestAnimationFrame(scrollToBottom)
    }

    const loadNewer = async () => {
        const newest = messages().at(-1)
        if (!newest || loadingNewer || !hasNewer()) return
        const version = windowVersion
        loadingNewer = true
        try {
            const page = await api.listChat({
                direction: 'newer', limit: CHAT_PAGE_SIZE, cursor_ts: newest.created_at, cursor_id: newest.id,
            })
            if (version !== windowVersion) return
            setMessages(previous => [...previous, ...page.reverse()])
            setHasNewer(page.length === CHAT_PAGE_SIZE)
        } catch {
            if (version === windowVersion) ui.toast('Could not load newer messages.', 'error')
        } finally {
            if (version === windowVersion) loadingNewer = false
        }
    }

    const onScroll = () => {
        if (ownScroll || (anchor && scrollRef?.scrollTop === anchor.scrollTop)) return
        // Scrolling up is how you say "stop following the bottom", and coming
        // back down is how you say "resume".
        stickToBottom = !hasNewer() && isAtBottom()
        rememberPosition()
        if (scrollRef && scrollRef.scrollTop < 120) void loadOlder()
        if (hasNewer() && isAtBottom()) void loadNewer()
    }

    // Reconcile the most-recent window from a poll (new / edited / deleted
    // messages) without discarding older history loaded via infinite scroll,
    // and only stick to the bottom if the user is already reading the latest.
    //
    // Every poll fetches brand-new message objects, even for rows that didn't
    // change. Naively replacing the tail with them would give <For> a new
    // reference for every message each cycle, so it tears down and rebuilds
    // the whole visible list every 5s (flicker, lost hover state, replayed
    // animations). Preserve the existing object identity for anything whose
    // content is actually unchanged so <For> only touches real diffs.
    const mergeRecent = (fetchedAsc: ChatMessage[]) => {
        if (hasNewer() || fetchedAsc.length === 0) return
        const stick = isAtBottom()
        const first = fetchedAsc[0]
        const cutoff = new Date(first.created_at).getTime()
        setMessages((prev) => {
            const boundary = prev.findIndex(message => message.id === first.id)
            const older = boundary >= 0 ? prev.slice(0, boundary) : prev.filter(message => {
                const time = new Date(message.created_at).getTime()
                return time < cutoff || (time === cutoff && message.id < first.id)
            })
            const merged = fetchedAsc.map((fresh) => {
                const existing = prev.find((m) => m.id === fresh.id)
                return existing && sameChatMessage(existing, fresh) ? existing : fresh
            })
            return [...older, ...merged]
        })
        if (stick) requestAnimationFrame(scrollToBottom)
    }

    // An optimistic change belongs to the scrollback and to the shared newest
    // window alike, so the docked preview shows a send, an edit or a delete on
    // the same frame this panel does rather than on its next poll.
    const applyLocal = (fn: (msgs: ChatMessage[]) => ChatMessage[]) => {
        setMessages(fn)
        mutateChatFeed(fn)
    }

    // Hand ownership to the shared queue before the editor resets. Waiting
    // for the network here would clear anything typed during the round trip.
    const sendMessage = async (content: string) => {
        const text = content.trim()
        const author = myId()
        if (!text || !author) return
        if (searchOpen()) closeSearch()
        if (hasNewer()) latest()
        stickToBottom = true
        queueChat(author, text, replyTo())
        setReplyTo(null)
        requestAnimationFrame(scrollToBottom)
    }

    const startEdit = (msg: ChatMessage) => {
        setEditingId(msg.id)
        setEditDraft(msg.content)
    }
    const cancelEdit = () => setEditingId(null)

    const saveEdit = async (msg: ChatMessage) => {
        const text = editDraft().trim()
        setEditingId(null)
        if (!text || text === msg.content) return
        const prev = messages()
        applyLocal((ms) => ms.map((m) => (m.id === msg.id ? { ...m, content: text, updated_at: new Date().toISOString() } : m)))
        try {
            const updated = await api.updateChat(msg.id, text)
            applyLocal((ms) => ms.map((m) => (m.id === updated.id ? updated : m)))
        } catch (err) {
            console.error('Failed to edit message:', err)
            setMessages(prev)
            void refreshChatFeed()
            ui.toast('Could not edit message.', 'error')
        }
    }

    const deleteMessage = async (msg: ChatMessage) => {
        const ok = await ui.confirm({ title: 'Delete message?', message: 'This message will be removed for everyone.', confirmLabel: 'Delete', danger: true })
        if (!ok) return
        const prev = messages()
        applyLocal((ms) => ms.filter((m) => m.id !== msg.id))
        try {
            await api.deleteChat(msg.id)
        } catch (err) {
            console.error('Failed to delete message:', err)
            setMessages(prev)
            void refreshChatFeed()
            ui.toast('Could not delete message.', 'error')
        }
    }

    onMount(() => {
        loadUsers()
        loadMessages()

        // Keeps the newest message in view as the rendered content settles.
        if (listRef && typeof ResizeObserver !== 'undefined') {
            const observer = new ResizeObserver(() => {
                if (stickToBottom) scrollToBottom()
                else restorePosition()
            })
            observer.observe(listRef)
            onCleanup(() => observer.disconnect())
        }

        // The poll itself is the shared feed's; this panel only says it is
        // watching, and reconciles each window it publishes (below).
        onCleanup(watchChatFeed())
    })

    // deferred: the first window is the one loadMessages already put on
    // screen, and merging it again would fight that initial scroll.
    createEffect(on(recentChat, (msgs) => mergeRecent(msgs), { defer: true }))

    // --- search ---

    const SEARCH_LIMIT = 50
    const [moreMatches, setMoreMatches] = createSignal(false)
    const [loadingMatches, setLoadingMatches] = createSignal(false)
    const earlierMatches = async () => {
        const cursor = results().at(-1)
        if (!cursor || loadingMatches()) return
        setLoadingMatches(true)
        try {
            const page = await api.listChat({
                q: query().trim(), limit: SEARCH_LIMIT, cursor_ts: cursor.created_at, cursor_id: cursor.id,
            })
            if (results().at(-1) !== cursor) return
            setResults(previous => [...previous, ...page])
            setMoreMatches(page.length === SEARCH_LIMIT)
        } catch {
            ui.toast('Could not load earlier matches.', 'error')
        } finally {
            setLoadingMatches(false)
        }
    }
    let searchTimer: ReturnType<typeof setTimeout> | undefined
    const runSearch = (text: string) => {
        setQuery(text)
        if (searchTimer) clearTimeout(searchTimer)
        const wanted = text.trim()
        if (!wanted) {
            setResults([])
            setSearching(false)
            return
        }
        setSearching(true)
        // Typed one letter at a time, so wait for a pause rather than asking
        // the server about every prefix on the way to the word.
        searchTimer = setTimeout(async () => {
            try {
                const hits = await api.listChat({ q: wanted, limit: SEARCH_LIMIT })
                // A slower earlier request must not land on top of a later
                // one: only the answer to what is in the box now counts.
                if (wanted !== query().trim()) return
                setResults(hits)
                setMoreMatches(hits.length === SEARCH_LIMIT)
            } catch (err) {
                console.error('Failed to search chat:', err)
                if (wanted === query().trim()) setResults([])
            } finally {
                if (wanted === query().trim()) setSearching(false)
            }
        }, 250)
    }

    const openSearch = () => {
        setSearchOpen(true)
        queueMicrotask(() => {
            searchInput?.focus()
            searchInput?.select()
        })
    }
    const closeSearch = () => {
        if (searchTimer) clearTimeout(searchTimer)
        setSearchOpen(false)
        setQuery('')
        setResults([])
        setSearching(false)
    }
    onCleanup(() => {
        if (searchTimer) clearTimeout(searchTimer)
    })

    // Fetch the target's neighborhood directly. Loading every intervening
    // page would also mount every intervening player and image.
    const jumpTo = async (id: string) => {
        const request = ++jumpRequest
        if (!messages().some(message => message.id === id)) {
            try {
                const page = (await api.listChat({ around_id: id, limit: CHAT_PAGE_SIZE + 1 })).reverse()
                if (request !== jumpRequest) return
                const index = page.findIndex(message => message.id === id)
                if (index < 0) {
                    ui.toast('That message is no longer available.', 'error')
                    return
                }
                resetWindow()
                stickToBottom = false
                setHasMoreOlder(index >= CHAT_PAGE_SIZE / 2)
                setHasNewer(page.length - index - 1 >= CHAT_PAGE_SIZE / 2)
                setMessages(page)
            } catch {
                if (request === jumpRequest) ui.toast('Could not load that message. Try again.', 'error')
                return
            }
        }
        stickToBottom = false
        setFlashId(id)
        requestAnimationFrame(() => {
            if (request !== jumpRequest) return
            const target = listRef?.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(id)}"]`)
            target?.scrollIntoView({ block: 'center' })
            rememberPosition(target ?? undefined)
        })
        setTimeout(() => setFlashId(current => current === id ? null : current), 2500)
    }

    // The initial feed window would otherwise overwrite a backlink's
    // history window if the request for the older message finished first.
    createEffect(on(() => loading() ? undefined : props.initialMessageId, (id) => {
        if (id) void jumpTo(id)
    }))

    const jumpToResult = async (target: ChatMessage) => {
        closeSearch()
        await jumpTo(target.id)
    }

    const jumpToAnswered = async (msg: ChatMessage) => {
        if (msg.reply_to_id) await jumpTo(msg.reply_to_id)
    }

    const copyResult = async (msg: ChatMessage) => {
        // The message as written, tokens and all: it is what was said, and it
        // pastes back into Athena as the same message. The line a result draws
        // is a flattened preview, and a flattened copy cannot be un-flattened.
        if (await copyText(msg.content)) ui.toast('Message copied.', 'success')
        else ui.toast('Could not reach the clipboard from this page.', 'error')
    }

    // Focus search belongs to whichever surface is in front, which in the
    // modal is this panel rather than the feed behind it. Capture phase: the
    // global handler listens on window too, and the first one to see the key
    // wins it.
    onMount(() => {
        const onKey = (e: KeyboardEvent) => {
            if (!props.hotkeys || !matchEvent(e, keybinds().focusSearch)) return
            e.preventDefault()
            e.stopPropagation()
            openSearch()
        }
        window.addEventListener('keydown', onKey, true)
        onCleanup(() => window.removeEventListener('keydown', onKey, true))
    })

    // Shared by a message and by the preview of the one a reply answers, which
    // carries the same two fields for the same reason.
    const nameOf = (who: { author_id?: string; display_name?: string }) => (who.author_id ? userName(who.author_id) : who.display_name || 'Unknown')
    const authorLabel = (msg: ChatMessage) => nameOf(msg)

    // Handed over by the composer on mount. Undefined without SEND_CHAT_MESSAGE,
    // where there is no composer to answer into and no Reply offered either.
    let composer: EditorHandle | undefined
    // Any message, including one that is nothing but a picture or an embed:
    // the answer is a link to it now, not a copy of words it may not have.
    const canReply = () => canSend()
    const reply = (msg: ChatMessage) => {
        setReplyTo(msg)
        // Nothing is typed for you, so the caret is the whole handover.
        composer?.focus()
    }

    // Wrapper objects for <For>, which diffs by reference. messages() gets a
    // new array on every poll (see mergeRecent), so recomputing this naively
    // would wrap every message in a fresh {msg, showHeader, dayHeading} object
    // each time, even ones mergeRecent kept stable, and <For> would still
    // rebuild their DOM. Reuse the previous wrapper when the message and its
    // computed flags are unchanged, so only genuine adds/edits/removes
    // re-render.
    let groupedCache = new Map<string, GroupedMessage>()
    const grouped = createMemo<GroupedMessage[]>(() => {
        const out: GroupedMessage[] = []
        const nextCache = new Map<string, GroupedMessage>()
        let prev: ChatMessage | null = null
        const local = hasNewer() ? [] : outgoingChat(myId())
        for (const msg of [...messages(), ...local]) {
            const created = new Date(msg.created_at)
            const prevCreated = prev ? new Date(prev.created_at) : null
            const sameAuthor = prev ? (prev.author_id ? prev.author_id === msg.author_id : prev.display_name === msg.display_name) : false
            const withinMinute = prevCreated ? sameLocalMinute(prevCreated, created) : false
            const newDay = !prevCreated || localDay(prevCreated) !== localDay(created)
            // A reply always shows its header. The line above it names the
            // message it answers, and hanging that under someone else's header
            // reads as though they wrote it.
            const showHeader = !(sameAuthor && withinMinute) || !!msg.reply_to_id
            const dayHeading = newDay ? formatDayHeading(created) : null
            const cached = groupedCache.get(msg.id)
            const entry =
                cached && cached.msg === msg && cached.showHeader === showHeader && cached.dayHeading === dayHeading
                    ? cached
                    : { msg, showHeader, dayHeading }
            nextCache.set(msg.id, entry)
            out.push(entry)
            prev = msg
        }
        groupedCache = nextCache
        return out
    })

    return (
        <div data-testid="chat-panel" class={`flex min-h-0 flex-col ${props.class ?? ''}`}>
            {/* Header. Search is an icon until it is wanted and an input once
                it is, so the header stays a header rather than a toolbar. */}
            <div class="bg-element border-element-accent flex items-center gap-2 border-b p-3">
                <span class="material-symbols-outlined text-highlight text-xl">message</span>
                <h2 class="text-main font-serif text-lg tracking-wide">Chat</h2>
                <Show when={hasNewer() && !searchOpen()}>
                    <button class="text-highlight-strong mx-auto text-xs font-bold hover:cursor-pointer hover:underline"
                        onClick={latest}>Jump to latest</button>
                </Show>
                <Show
                    when={searchOpen()}
                    fallback={
                        <button
                            onClick={openSearch}
                            data-testid="chat-search-open"
                            class="text-sub hover:text-main ml-auto shrink-0 transition-colors hover:cursor-pointer"
                            title="Search chat"
                            aria-label="Search chat"
                        >
                            <span class="material-symbols-outlined text-xl">search</span>
                        </button>
                    }
                >
                    <div class="relative ml-auto min-w-0 flex-1 sm:max-w-64">
                        <span class="material-symbols-outlined text-sub pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-base">search</span>
                        <input
                            ref={searchInput}
                            type="text"
                            value={query()}
                            onInput={(e) => runSearch(e.currentTarget.value)}
                            onKeyDown={(e) => {
                                if (e.key !== 'Escape') return
                                // Closes the search, not the chat: the global
                                // handler skips a key a component has taken.
                                e.preventDefault()
                                e.stopPropagation()
                                closeSearch()
                            }}
                            placeholder="Search chat…"
                            data-testid="chat-search"
                            aria-label="Search chat"
                            class="bg-element-matte text-main border-element-accent focus:border-highlight w-full rounded-md border py-1 pl-8 pr-7 text-sm focus:outline-none"
                        />
                        <button
                            onClick={closeSearch}
                            class="text-sub hover:text-main absolute right-1.5 top-1/2 -translate-y-1/2 transition-colors hover:cursor-pointer"
                            title="Close search"
                            aria-label="Close search"
                        >
                            <span class="material-symbols-outlined text-base">close</span>
                        </button>
                    </div>
                </Show>
                <Show when={props.onClose}>
                    <button onClick={() => props.onClose?.()} class="text-sub hover:text-plain shrink-0 transition-colors" aria-label="Close chat">
                        <span class="material-symbols-outlined">close</span>
                    </button>
                </Show>
            </div>

            {/* Messages, with search results laid over them rather than in
                place of them: unmounting the scrollback would lose the scroll
                position, and with it the resize observer pinned to the list. */}
            <div class="relative min-h-0 flex-1">
            <div ref={scrollRef} onScroll={onScroll} data-testid="chat-scroll" class="h-full overflow-y-auto p-4 [overflow-anchor:none]">
              <div ref={listRef}>
                <Show when={loading()}>
                    <p class="text-sub text-center text-sm">Loading…</p>
                </Show>
                {/* Older-history loader, shown while scrolling up fetches a page. */}
                <Show when={loadingOlder()}>
                    <p class="bg-element-matte text-sub pointer-events-none absolute inset-x-0 top-0 z-10 py-2 text-center text-xs">Loading earlier messages…</p>
                </Show>
                <Show when={grouped().length === 0 && !loading()}>
                    <p class="text-sub/60 text-center text-sm italic">No messages yet. Type a quick thought!</p>
                </Show>
                <For each={grouped()}>
                    {({ msg, showHeader, dayHeading }) => {
                        const pending = 'delivery' in msg ? msg : undefined
                        // Long-press own messages → edit/delete on touch (the
                        // hover buttons below are invisible without a pointer).
                        const lp = createLongPress(() => {
                            if (pending || editingId() === msg.id) return
                            const actions = []
                            // First, and ungated: replying is the one action
                            // that applies to someone else's message too.
                            if (canReply()) actions.push({ label: 'Reply', icon: 'reply', onSelect: () => reply(msg) })
                            if (canEdit(msg)) actions.push({ label: 'Edit', icon: 'edit', onSelect: () => startEdit(msg) })
                            if (canDelete(msg))
                                actions.push({ label: 'Delete', icon: 'delete', danger: true, onSelect: () => deleteMessage(msg) })
                            if (!actions.length) return
                            ui.actionSheet({ title: 'Message', actions })
                        })
                        return [
                            <Show when={dayHeading}>
                                <div
                                    data-testid="chat-day-divider"
                                    role="separator"
                                    aria-label={dayHeading ?? undefined}
                                    class="mt-6 mb-1 flex items-center gap-3"
                                >
                                    <div class="bg-element-accent h-px flex-1" />
                                    <span class="text-sub shrink-0 text-[11px] font-semibold">{dayHeading}</span>
                                    <div class="bg-element-accent h-px flex-1" />
                                </div>
                            </Show>,
                            <div
                                {...lp.handlers}
                                data-message-id={msg.id}
                                classList={{
                                    'mt-4': showHeader,
                                    'mt-0.5': !showHeader,
                                    // Fades out on its own, so a jump lands on something the eye
                                    // can pick out without leaving the scrollback marked up.
                                    'bg-highlight/15 rounded-md': flashId() === msg.id,
                                }}
                                class="group relative isolate flow-root transition-colors duration-700"
                            >
                                {/* What this message answers, drawn above it.
                                    A line rather than a copy of the text: the
                                    id is the link, so it says what the message
                                    says now and can be followed back to it. */}
                                <Show when={msg.reply_to_id}>
                                    <div class="text-sub/80 flex min-w-0 items-center gap-1 pl-0.5 text-[11px]">
                                        <span class="material-symbols-outlined text-[13px] leading-none">reply</span>
                                        <Show
                                            when={msg.reply_to && !msg.reply_to.deleted ? msg.reply_to : null}
                                            fallback={
                                                <span data-testid="chat-reply-gone" class="italic">
                                                    That message was deleted.
                                                </span>
                                            }
                                        >
                                            {(answered) => (
                                                <button
                                                    type="button"
                                                    data-testid="chat-reply-line"
                                                    onClick={() => void jumpToAnswered(msg)}
                                                    title="Go to the message this answers"
                                                    aria-label={`Go to the message from ${nameOf(answered())} this answers`}
                                                    class="hover:text-main flex min-w-0 items-center gap-1 text-left hover:cursor-pointer"
                                                >
                                                    <span class="text-highlight-strong shrink-0 font-bold">{nameOf(answered())}</span>
                                                    <span class="min-w-0 truncate">{previewLine(answered().content)}</span>
                                                </button>
                                            )}
                                        </Show>
                                    </div>
                                </Show>

                                <Show when={showHeader}>
                                    <div data-testid="chat-message-header" class="flex items-baseline gap-2">
                                        <span class="text-highlight-strong text-xs font-bold">{authorLabel(msg)}</span>
                                        <Show when={msg.is_legacy}>
                                            <span class="rounded bg-yellow-900/40 px-1 text-[10px] text-yellow-400">Legacy</span>
                                        </Show>
                                        <span class="text-sub text-[11px]">
                                            {isToday(msg.created_at)
                                                ? formatTime(msg.created_at)
                                                : formatNumericDateTime(msg.created_at)}
                                        </span>
                                    </div>
                                </Show>

                                <div class="chat-message-body flex items-start gap-2">
                                    <div class="min-w-0 flex-1">
                                        <Show
                                            when={editingId() === msg.id}
                                            fallback={
                                                <div class="text-sm leading-snug">
                                                    <MomentBody
                                                        content={msg.content}
                                                        class="text-main text-sm"
                                                        onOpenMoment={props.onOpenMoment}
                                                        onOpenTodo={props.onOpenTodo}
                                                        onOpenCanvas={props.onOpenCanvas}
                                                        onOpenProject={props.onOpenProject}
                                                        onOpenDoc={props.onOpenDoc}
                                                    />
                                                    <Show when={!pending}><LinkPreviewList content={msg.content} /></Show>
                                                    <Show when={pending}>
                                                        {(row) => (
                                                            <div role="status" class="text-sub mt-1 flex flex-wrap items-center gap-3 text-xs">
                                                                <Show when={row().delivery === 'failed'} fallback="Sending…">
                                                                    <span class="text-danger">Send not confirmed</span>
                                                                    <button class="text-highlight-strong font-bold hover:underline" onClick={() => retryChat(row())}>Retry</button>
                                                                    <button class="hover:underline" onClick={() => dismissChat(row())}>Dismiss</button>
                                                                </Show>
                                                            </div>
                                                        )}
                                                    </Show>
                                                    <Show when={wasEdited(msg)}>
                                                        <span class="text-sub/60 ml-1 text-[10px]">(edited)</span>
                                                    </Show>
                                                </div>
                                            }
                                        >
                                            {/* Discord-style inline edit */}
                                            <textarea
                                                value={editDraft()}
                                                ref={(el) =>
                                                    queueMicrotask(() => {
                                                        el.focus()
                                                        // Caret at the end, so a long message does not
                                                        // start you typing in front of your own text.
                                                        el.setSelectionRange(el.value.length, el.value.length)
                                                        fitEditBox(el)
                                                    })
                                                }
                                                onInput={(e) => {
                                                    setEditDraft(e.currentTarget.value)
                                                    fitEditBox(e.currentTarget)
                                                }}
                                                onKeyDown={(e) => {
                                                    if (e.key === 'Enter' && !e.shiftKey) {
                                                        e.preventDefault()
                                                        void saveEdit(msg)
                                                    } else if (e.key === 'Escape') {
                                                        cancelEdit()
                                                    }
                                                }}
                                                class="bg-element-matte text-main border-element-accent focus:border-highlight w-full resize-none overflow-y-auto rounded-md border px-2 py-1.5 text-sm focus:outline-none"
                                            />
                                            <div class="text-sub/70 mt-0.5 text-[10px]">
                                                Enter to save · Esc to{' '}
                                                <button onClick={cancelEdit} class="underline hover:cursor-pointer">
                                                    cancel
                                                </button>
                                            </div>
                                        </Show>
                                    </div>

                                    {/* Hover actions, each gated on its own permission */}
                                    <Show when={!pending && (canReply() || canEdit(msg) || canDelete(msg)) && editingId() !== msg.id}>
                                        <div class="shrink-0 flex items-center gap-1 opacity-0 transition-opacity group-hover:opacity-100">
                                            {/* Ungated by author: answering
                                                someone else is the whole point. */}
                                            <Show when={canReply()}>
                                                <button
                                                    onClick={() => reply(msg)}
                                                    title="Reply"
                                                    aria-label={`Reply to ${authorLabel(msg)}`}
                                                    class="text-sub hover:text-main hover:cursor-pointer"
                                                >
                                                    <span class="material-symbols-outlined text-sm">reply</span>
                                                </button>
                                            </Show>
                                            <Show when={canEdit(msg)}>
                                                <button onClick={() => startEdit(msg)} title="Edit" class="text-sub hover:text-main hover:cursor-pointer">
                                                    <span class="material-symbols-outlined text-sm">edit</span>
                                                </button>
                                            </Show>
                                            <Show when={canDelete(msg)}>
                                                <button onClick={() => deleteMessage(msg)} title="Delete" class="text-sub hover:text-danger hover:cursor-pointer">
                                                    <span class="material-symbols-outlined text-sm">delete</span>
                                                </button>
                                            </Show>
                                        </div>
                                    </Show>
                                </div>
                            </div>,
                        ]
                    }}
                </For>
              </div>
            </div>

            <Show when={searchOpen() && query().trim()}>
                <div data-testid="chat-search-results" class="bg-element-matte absolute inset-0 overflow-y-auto p-3">
                    <Show when={!searching()} fallback={<p class="text-sub text-center text-sm">Searching…</p>}>
                        <Show when={results().length > 0} fallback={<p class="text-sub/60 text-center text-sm italic">No messages match that.</p>}>
                            <p class="text-sub/70 mb-2 text-[11px] font-bold uppercase tracking-widest">
                                {results().length}
                                {moreMatches() ? '+' : ''} {results().length === 1 ? 'match' : 'matches'}
                            </p>
                            <div class="flex flex-col gap-1">
                                <For each={results()}>
                                    {(msg) => (
                                        // A div, not a button: it holds the copy
                                        // control, and a button cannot contain a
                                        // button. Enter and Space are given back by
                                        // hand, since only a real button has them.
                                        <div
                                            role="button"
                                            tabindex={0}
                                            data-testid="chat-search-result"
                                            onClick={() => void jumpToResult(msg)}
                                            onKeyDown={(e) => {
                                                if (e.key !== 'Enter' && e.key !== ' ') return
                                                e.preventDefault()
                                                void jumpToResult(msg)
                                            }}
                                            class="border-element-accent hover:border-highlight w-full rounded-md border p-2 text-left transition-colors hover:cursor-pointer"
                                        >
                                            <div class="flex items-baseline gap-2">
                                                <span class="text-highlight-strong text-xs font-bold">{authorLabel(msg)}</span>
                                                <span class="text-sub text-[11px]">{formatTime(msg.created_at)}</span>
                                                <button
                                                    type="button"
                                                    data-testid="chat-search-copy"
                                                    onClick={(e) => {
                                                        // The row jumps; this does not.
                                                        e.stopPropagation()
                                                        void copyResult(msg)
                                                    }}
                                                    title="Copy the text"
                                                    aria-label={`Copy the message from ${authorLabel(msg)}`}
                                                    class="text-sub hover:text-main ml-auto flex shrink-0 items-center self-center hover:cursor-pointer"
                                                >
                                                    <span class="material-symbols-outlined text-sm">content_copy</span>
                                                </button>
                                            </div>
                                            {/* Plain text, not the render pipeline: a result is a
                                                line to recognise, and the message itself is one
                                                click away. */}
                                            <p class="text-main line-clamp-3 whitespace-pre-wrap text-sm">
                                                {stripEmbedTokens(msg.content).trim() || msg.content}
                                            </p>
                                        </div>
                                    )}
                                </For>
                                <Show when={moreMatches()}>
                                    <button class="text-highlight-strong py-3 text-sm font-semibold hover:underline"
                                        disabled={loadingMatches()} onClick={earlierMatches}>
                                        {loadingMatches() ? 'Loading...' : 'Show earlier matches'}
                                    </button>
                                </Show>
                            </div>
                        </Show>
                    </Show>
                </div>
            </Show>
            </div>

            {/* Composer: unified editor, chat chrome. Absent without
                SEND_CHAT_MESSAGE. The default role has it, but a custom role
                need not, and offering a composer the server will refuse reads
                as a broken app rather than a permission you lack. */}
            <Show
                when={canSend()}
                fallback={
                    <div class="bg-element border-element-accent text-sub/70 border-t p-3 text-center text-xs italic">
                        You can read this conversation but not post to it.
                    </div>
                }
            >
                <div class="bg-element border-element-accent border-t p-3">
                    {/* Nothing is put in the draft: the target is state beside
                        it, so what gets sent is only what was typed. */}
                    <Show when={replyTo()}>
                        {(answering) => (
                            <div
                                data-testid="chat-replying-to"
                                class="bg-element-matte border-element-accent text-sub mb-2 flex min-w-0 items-center gap-1.5 rounded-md border px-2 py-1 text-[11px]"
                            >
                                <span class="material-symbols-outlined text-[13px] leading-none">reply</span>
                                <span class="shrink-0">Replying to</span>
                                <span class="text-highlight-strong shrink-0 font-bold">{authorLabel(answering())}</span>
                                <span class="min-w-0 truncate">{previewLine(answering().content)}</span>
                                <button
                                    type="button"
                                    onClick={() => setReplyTo(null)}
                                    title="Stop replying"
                                    aria-label="Stop replying"
                                    class="text-sub hover:text-main ml-auto shrink-0 hover:cursor-pointer"
                                >
                                    <span class="material-symbols-outlined text-sm">close</span>
                                </button>
                            </div>
                        )}
                    </Show>
                    <Editor
                        chrome="chat"
                        onSubmit={(_t, content) => sendMessage(content)}
                        onEscape={() => {
                            // Escape backs out of the reply first and the
                            // composer second, so a mistaken Reply costs one
                            // key rather than a hunt for the close button.
                            if (!replyTo()) return false
                            setReplyTo(null)
                            return true
                        }}
                        onReady={(handle) => (composer = handle)}
                    />
                </div>
            </Show>
        </div>
    )
}
