export interface PreviewMedia {
    kind: 'youtube' | 'post' | 'video' | 'audio' | 'image' | 'reddit' | 'instagram' | 'tiktok' | 'share'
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
    if (['instagram.com', 'm.instagram.com'].includes(host)) {
        const match = path.match(/^\/(?:[\w.]+\/)?(reels?|p)\/([\w-]+)(?:\/|$)/)
        if (!match) return
        const type = match[1] === 'p' ? 'p' : 'reel'
        return { kind: 'instagram', src: 'https://www.instagram.com/' + type + '/' + match[2] + '/embed/' }
    }
    if (['tiktok.com', 'm.tiktok.com', 'vm.tiktok.com', 'vt.tiktok.com'].includes(host)) {
        const id = path.match(/^\/(?:@[\w.]+\/(?:video|photo)|v|player\/v1|embed\/v2)\/(\d{1,20})(?:\.html)?(?:\/|$)/)?.[1]
        if (id) return { kind: 'tiktok', src: 'https://www.tiktok.com/player/v1/' + id }
        if (/^\/t\/[\w-]+/.test(path) || /^(vm|vt)\./.test(host)) return { kind: 'share', src: link }
        return
    }
    if (['reddit.com', 'old.reddit.com', 'new.reddit.com', 'm.reddit.com', 'redd.it'].includes(host)) {
        if (/^\/(?:r\/\w+\/)?s\/[\w-]+/.test(path) || (host === 'redd.it' && /^\/[a-z0-9]+\/?$/i.test(path))) {
            return { kind: 'share', src: link }
        }
        const post = path.match(/^\/(?:(?:r|user)\/\w[\w-]*\/)?comments\/[a-z0-9]+(?:\/[\w%-]+){0,2}\/?$/i)
        if (post) return { kind: 'reddit', src: 'https://embed.reddit.com' + path + '?embed=true&ref_source=embed&ref=share' }
    }
    if (/\.(mp4|webm|mov|m4v|ogv)$/i.test(path)) return { kind: 'video', src: link }
    if (/\.(mp3|m4a|wav|ogg|oga|opus|flac|aac)$/i.test(path)) return { kind: 'audio', src: link }
    if (/\.(png|jpe?g|gif|webp|avif)$/i.test(path)) return { kind: 'image', src: link }
}
