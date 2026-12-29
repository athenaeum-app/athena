import { describe, expect, it } from 'vitest'
import { previewMedia } from './previewMedia'

describe('previewMedia', () => {
    it.each(['youtu.be/', 'www.youtube.com/watch?v=', 'm.youtube.com/shorts/', 'youtube.com/live/'])(
        'recognizes %s and preserves the start time',
        (prefix) => {
            const separator = prefix.includes('?') ? '&' : '?'
            expect(previewMedia('https://' + prefix + 'abc-123_456' + separator + 't=1m5s&other=ignored')).toEqual({
                kind: 'youtube', src: 'https://www.youtube-nocookie.com/embed/abc-123_456?start=65',
            })
        },
    )

    it.each(['x.com/user', 'mobile.twitter.com/i/web'])('keeps the full post ID from %s', (prefix) => {
        expect(previewMedia('https://' + prefix + '/status/1234567890123456789/photo/1')?.src)
            .toBe('https://platform.twitter.com/embed/Tweet.html?dnt=true&hideThread=true&id=1234567890123456789')
    })

    it.each(['youtube.com.example/watch?v=abc-123_456', 'x.com/user', 'youtu.be/bad', 'example.org/?file=clip.mp4'])(
        'keeps %s as a regular link preview',
        (path) => expect(previewMedia('https://' + path)).toBeUndefined(),
    )

    it.each([['MP4', 'video'], ['mp3', 'audio'], ['gif', 'image']])('keeps query parameters on %s files', (extension, kind) => {
        const src = 'https://example.org/file.' + extension + '?token=123'
        expect(previewMedia(src)).toEqual({ kind, src })
    })
})
