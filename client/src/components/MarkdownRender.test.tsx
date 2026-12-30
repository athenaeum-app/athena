import { expect, it, vi } from 'vitest'
import { render } from '@solidjs/testing-library'
import { createSignal } from 'solid-js'
import { micromark } from 'micromark'
import { MarkdownText } from './MarkdownText'

vi.mock('micromark', async importOriginal => {
    const original = await importOriginal<typeof import('micromark')>()
    return { ...original, micromark: vi.fn(original.micromark) }
})

it('parses once per body, including changes to highlighted code', () => {
    const [content, setContent] = createSignal('**First** <script>untrusted</script>')
    const { container } = render(() => <MarkdownText content={content()} />)
    expect(micromark).toHaveBeenCalledTimes(1)
    expect(container.querySelector('strong')?.textContent).toBe('First')
    expect(container.querySelector('script')).toBeNull()
    for (const value of [3, 4]) {
        setContent(`\`\`\`js\nlet count = ${value}\n\`\`\``)
        expect(container.querySelector('pre .hljs-keyword')?.textContent).toBe('let')
        expect(container.querySelectorAll('pre .copy-btn')).toHaveLength(1)
    }
    expect(micromark).toHaveBeenCalledTimes(3)
})
