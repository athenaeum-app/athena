import { describe, it, expect, vi, beforeEach } from 'vitest'
import { api, type ChatMessage } from './api'
import { recentChat, refreshChatFeed, mutateChatFeed, watchChatFeed, outgoingChat, queueChat, retryChat } from './chatFeed'

vi.mock('./api', () => ({ api: { listChat: vi.fn(), sendChat: vi.fn() } }))

const message = (id: string, content: string, updated = '2026-01-01T00:00:00Z'): ChatMessage => ({
    id,
    author_id: 'u1',
    content,
    is_legacy: false,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: updated,
})

describe('the shared chat feed', () => {
    beforeEach(() => {
        vi.mocked(api.listChat).mockReset()
        vi.mocked(api.sendChat).mockReset()
        mutateChatFeed(() => [])
    })

    it('shows queued sends immediately, delivers them in order and ignores an older poll', async () => {
        let completePoll!: (messages: ChatMessage[]) => void
        vi.mocked(api.listChat).mockReturnValue(new Promise((resolve) => { completePoll = resolve }))
        const poll = refreshChatFeed()
        let acceptFirst!: (msg: ChatMessage) => void
        vi.mocked(api.sendChat)
            .mockReturnValueOnce(new Promise((resolve) => { acceptFirst = resolve }))
            .mockImplementation(async (content, _, id) => message(id!, content))
        queueChat('u1', 'one')
        queueChat('u1', 'two')
        const queued = outgoingChat('u1')
        expect(queued.map((item) => item.content)).toEqual(['one', 'two'])
        expect(outgoingChat('u2')).toHaveLength(0)
        await vi.waitFor(() => expect(api.sendChat).toHaveBeenCalledTimes(1))
        acceptFirst(message(queued[0].id, 'one'))
        await vi.waitFor(() => expect(outgoingChat('u1')).toHaveLength(0))
        completePoll([])
        await poll
        expect(recentChat().map((item) => item.content)).toEqual(['one', 'two'])
    })

    it('keeps a failed reply for retry and reconciles a poll that confirms it first', async () => {
        let acceptRetry!: (msg: ChatMessage) => void
        vi.mocked(api.sendChat)
            .mockRejectedValueOnce(new Error('disconnected'))
            .mockReturnValueOnce(new Promise((resolve) => { acceptRetry = resolve }))
        queueChat('u1', 'answer', message('parent', 'question'))
        await vi.waitFor(() => expect(outgoingChat('u1')[0]?.delivery).toBe('failed'))
        const failed = outgoingChat('u1')[0]
        expect(failed.reply_to?.content).toBe('question')
        retryChat(failed)
        retryChat(failed)
        await vi.waitFor(() => expect(api.sendChat).toHaveBeenCalledTimes(2))
        expect(api.sendChat).toHaveBeenLastCalledWith('answer', 'parent', failed.id, 'u1')
        const confirmed = message(failed.id, 'answer')
        vi.mocked(api.listChat).mockResolvedValue([confirmed])
        await refreshChatFeed()
        expect(outgoingChat('u1')).toHaveLength(0)
        acceptRetry(confirmed)
        await Promise.resolve()
        expect(recentChat()).toEqual([confirmed])
    })

    it('publishes the newest window oldest-first, the order both readers render in', async () => {
        // The API answers newest-first.
        vi.mocked(api.listChat).mockResolvedValue([message('b', 'second'), message('a', 'first')])
        await refreshChatFeed()
        expect(recentChat().map((m) => m.content)).toEqual(['first', 'second'])
    })

    it('keeps the identity of messages a poll did not change', async () => {
        vi.mocked(api.listChat).mockResolvedValue([message('b', 'second'), message('a', 'first')])
        await refreshChatFeed()
        const before = recentChat()

        // A fresh poll: new objects for the same rows, plus one real edit.
        vi.mocked(api.listChat).mockResolvedValue([message('b', 'edited', '2026-02-02T00:00:00Z'), message('a', 'first')])
        await refreshChatFeed()
        const after = recentChat()

        // Handing <For> a new reference for every message each cycle would
        // rebuild the whole visible list every five seconds.
        expect(after[0]).toBe(before[0])
        expect(after[1]).not.toBe(before[1])
        expect(after[1].content).toBe('edited')
    })

    it('shares one request between callers that overlap', async () => {
        vi.mocked(api.listChat).mockResolvedValue([message('a', 'first')])
        await Promise.all([refreshChatFeed(), refreshChatFeed()])
        expect(api.listChat).toHaveBeenCalledTimes(1)
    })

    it('takes a local change straight away, which is what keeps the preview level with the panel', async () => {
        vi.mocked(api.listChat).mockResolvedValue([message('a', 'first')])
        await refreshChatFeed()

        mutateChatFeed((msgs) => [...msgs, message('b', 'just sent')])
        expect(recentChat().map((m) => m.content)).toEqual(['first', 'just sent'])

        mutateChatFeed((msgs) => msgs.filter((m) => m.id !== 'a'))
        expect(recentChat().map((m) => m.content)).toEqual(['just sent'])
    })

    it('polls only while something is watching', async () => {
        vi.useFakeTimers()
        vi.mocked(api.listChat).mockResolvedValue([])
        const stop = watchChatFeed()
        expect(api.listChat).toHaveBeenCalledTimes(1)

        await vi.advanceTimersByTimeAsync(5000)
        expect(api.listChat).toHaveBeenCalledTimes(2)

        stop()
        await vi.advanceTimersByTimeAsync(15000)
        expect(api.listChat).toHaveBeenCalledTimes(2)
        vi.useRealTimers()
    })
})
