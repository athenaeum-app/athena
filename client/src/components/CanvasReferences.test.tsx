import { describe, expect, it } from 'vitest'
import { pastedReference } from './CanvasReferences'
import { EMBED_KINDS } from '../embedSearch'

describe('pasting an Embed onto Canvas', () => {
    for (const spec of EMBED_KINDS) {
        it('accepts a ' + spec.kind + ' token', () => {
            const id = spec.kind === 'agenda' ? 'projects' : 'abcdef-123456'
            expect(pastedReference(' ' + spec.token(id) + '\n')).toEqual({ type: 'embed', kind: spec.kind, id })
        })
    }

    it('accepts a bare Agenda and leaves prose, code and multiple tokens alone', () => {
        expect(pastedReference('::agenda::')?.id).toBe('all')
        for (const text of ['- [[123456]]', '`[[123456]]`', 'See [[123456]]', '[[123456]] [[654321]]', '::agenda:wrong::']) {
            expect(pastedReference(text)).toBeUndefined()
        }
    })
})
