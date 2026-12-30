import { describe, expect, it } from 'vitest'
import type { Canvas, CanvasEdge, CanvasNode } from './api'
import { arrangeNodes, connectionOf, framesOf, layouts, perimeter } from './canvasGeometry'
import { canvasSVG, imagePDF } from './canvasExport'

function node(id: string, style?: string): CanvasNode {
    return { id, canvas_id: 'example', kind: 'text', content: id, style, w: 180, h: 80, x: 10, y: 20, z_order: 0, created_at: '', updated_at: '' }
}

function edge(from: string, to: string): CanvasEdge {
    return { id: from + to, from_node: from, to_node: to, canvas_id: 'example', created_at: '' }
}

describe('Canvas geometry', () => {
    it('ends connectors on the perimeter, including vertical and coincident nodes', () => {
        const from = node('start')
        expect(perimeter(from, { ...from, x: 700 })).toEqual({ x: 190, y: 60 })
        expect(perimeter(from, { ...from, y: -700 })).toEqual({ x: 100, y: 20 })
        expect(perimeter(from, from)).toEqual({ x: 100, y: 60 })
    })

    it('keeps a fallback direction when an old node has no line style', () => {
        expect(connectionOf(node('a', 'not json'), 'ab').arrow).toBe('forward')
        expect(connectionOf(node('a', '{"connections":{"ab":{"arrow":"reverse"}}}'), 'ab').arrow).toBe('reverse')
    })

    it.each(layouts)('%s arranges cycles, disconnected nodes and groups without overlaps', layout => {
        const style = JSON.stringify({ frame: { id: '1', name: 'Plan' } })
        const nodes = [node('a'), node('b'), node('c', style), node('d', style), node('e')]
        const edges = [edge('a', 'b'), edge('b', 'a'), edge('c', 'd')]
        const moves = arrangeNodes({ nodes, edges }, layout)
        expect(new Set(moves.map(move => move.id))).toEqual(new Set(nodes.map(item => item.id)))
        const placed = nodes.map(item => ({ ...item, ...moves.find(move => move.id === item.id)! }))
        const [frame] = framesOf(placed)
        expect(frame.name).toBe('Plan')
        const boxes = [frame, ...placed.filter(item => !item.style)]
        for (const box of boxes) {
            for (const other of boxes) {
                if (box === other) continue
                expect(box.x + box.w <= other.x || other.x + other.w <= box.x ||
                    box.y + box.h <= other.y || other.y + other.h <= box.y).toBe(true)
            }
        }
    })

    it('places child nodes below the root and honours reversed arrows', () => {
        const nodes = [node('a', '{"connections":{"ab":{"arrow":"reverse"}}}'), node('b')]
        const [first, second] = arrangeNodes({ nodes, edges: [edge('a', 'b')] }, 'Hierarchy')
        expect(first.y).toBeGreaterThan(second.y)
    })
})

describe('portable Canvas exports', () => {
    it('escapes node and frame text and discards unsafe paint values', async () => {
        const style = JSON.stringify({ frame: { id: 'x', name: '<frame>' }, color: 'url(https://example.com)' })
        const canvas: Canvas = { id: 'example', title: '<title>', created_at: '', updated_at: '', nodes: [node('<script>', style)], edges: [] }
        const { blob } = await canvasSVG(canvas, new Map())
        const source = await blob.text()
        expect(source).toContain('&lt;script&gt;')
        expect(source).toContain('&lt;frame&gt;')
        expect(source).not.toContain('example.com')
        expect(new DOMParser().parseFromString(source, 'image/svg+xml').querySelector('parsererror')).toBeNull()
    })

    it('indexes PDF objects by byte offsets after an embedded binary stream', async () => {
        const binary = new Blob([new Uint8Array([255, 216, 255, 217])])
        const file = imagePDF(binary, 800, 600)
        const data = await file.text()
        const offset = Number(data.match(/startxref\n(\d+)/)?.[1])
        expect(data.slice(offset)).toMatch(/^xref\n0 6/)
        const entries = [...data.matchAll(/(\d{10}) 00000 n/g)]
        expect(entries).toHaveLength(5)
        entries.forEach(([_, start], index) => expect(data.slice(Number(start))).toMatch(new RegExp('^' + (index + 1) + ' 0 obj')))
    })
})
