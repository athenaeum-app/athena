import { it, expect } from 'vitest'
import { render } from '@solidjs/testing-library'
import { MomentBody } from './MomentBody'

it('separates prose without requiring a blank line or rewriting code', () => {
    const content = 'first\n---\nsecond\n---\n## Heading\n~~~\nexample\n---\n~~~'
    const { container } = render(() => <MomentBody content={content} />)
    expect(container.querySelectorAll('hr')).toHaveLength(2)
    expect(Array.from(container.querySelectorAll('h2'), heading => heading.textContent)).toEqual(['Heading'])
    expect(container.querySelector('pre')?.textContent).toContain('example\n---')
})
