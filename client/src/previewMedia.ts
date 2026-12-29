export interface PreviewMedia {
    kind: 'youtube' | 'post' | 'video' | 'audio' | 'image'
    src: string
}

function startSeconds(value: string): number {
    if (/^\d+$/.test(value)) return Number(value)
    const parts = value.match(/^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/)
    if (!parts) return 0
    return Number(parts[1] || 0) * 3600 + Number(parts[2] || 0) * 60 + Number(parts[3] || 0)
}

// Only known providers can create frames. Never load HTML supplied by a page's metadata.
export function previewMedia(link: string): PreviewMedia | undefined {
    let url: URL
    try {
        url = new URL(link)
    } catch {
        return
    }
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return
    const host = url.host.replace(/^www\./, '')
    const path = url.pathname
    const query = url.searchParams
    if (['youtu.be', 'youtube.com', 'm.youtube.com', 'music.youtube.com', 'youtube-nocookie.com'].includes(host)) {
        const id = host === 'youtu.be' ? path.split('/')[1]
            : path === '/watch' ? query.get('v')
            : path.match(/^\/(?:embed|shorts|live)\/([^/]+)/)?.[1]
        if (!id || !/^[\w-]{11}$/.test(id)) return
        const start = startSeconds(query.get('t') || query.get('start') || url.hash.replace(/^#t=/, ''))
        const suffix = start > 0 && Number.isSafeInteger(start) ? '?start=' + start : ''
        return { kind: 'youtube', src: 'https://www.youtube-nocookie.com/embed/' + id + suffix }
    }
    if (/^(?:mobile\.|m\.)?(?:x|twitter)\.com$/.test(host)) {
        const id = path.match(/^\/(?:\w+|i\/web)\/status(?:es)?\/(\d{1,20})(?:\/|$)/)?.[1]
        if (id) return { kind: 'post', src: 'https://platform.twitter.com/embed/Tweet.html?dnt=true&hideThread=true&id=' + id }
        return
    }
    if (/\.(mp4|webm|mov|m4v|ogv)$/i.test(path)) return { kind: 'video', src: link }
    if (/\.(mp3|m4a|wav|ogg|oga|opus|flac|aac)$/i.test(path)) return { kind: 'audio', src: link }
    if (/\.(png|jpe?g|gif|webp|avif)$/i.test(path)) return { kind: 'image', src: link }
}
