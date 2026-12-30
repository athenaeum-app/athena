import { describe, expect, it } from 'vitest'
import { collectionBody, extendGraph } from './canvasActions'
import type { RelatedEntity } from './relationships'

const root: RelatedEntity = {kind:'moment', id:'root', title:'Root'}
const doc: RelatedEntity = {kind:'doc', id:'document', title:'Brief'}
const canvas: RelatedEntity = {kind:'canvas', id:'canvas', title:'Ideas'}

describe('Explore in Canvas', () => {
    it('keeps link directions and deduplicates repeated references and cycles', () => {
        const first = extendGraph([root], [], root, [canvas, canvas], [doc, doc, root])
        const second = extendGraph(first.entities, first.connections, doc, [root], [root])
        const body = collectionBody(second.entities, second.connections, 'Explore')
        expect(body.nodes.map(node => node.kind)).toEqual(['moment-ref', 'canvas-ref', 'doc-ref'])
        expect(body.edges).toEqual([{from:1, to:0}, {from:0, to:2}, {from:2, to:0}])
    })

    it('drops hidden endpoints and chat sources without copying message text', () => {
        const graph = extendGraph([root], [], root, [{kind:'chat', id:'message', title:'Conversation'}], [doc])
        expect(graph.entities).toEqual([root, doc])
        expect(collectionBody([root], graph.connections, 'Filtered').edges).toEqual([])
    })
})
