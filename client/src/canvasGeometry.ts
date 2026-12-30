import type { Canvas, CanvasNode } from './api'

export interface Connection {
    label: string
    color: string
    dashed: boolean
    arrow: 'forward' | 'both' | 'none' | 'reverse'
}

export interface Frame {
    id: string
    name: string
}

export interface CanvasStyle {
    color?: string
    frame?: Frame
    connections?: Record<string, Connection>
}

// Older clients round-trip unknown presentation fields when editing colour,
// so a frame or line edit does not change the underlying node or edge format.
export function canvasStyle(node: CanvasNode): CanvasStyle {
    try {
        const value = JSON.parse(node.style || '{}')
        return value && typeof value === 'object' ? value : {}
    } catch {
        return {}
    }
}

export function frameOf(node: CanvasNode) {
    const frame = canvasStyle(node).frame
    if (frame && typeof frame.id === 'string' && typeof frame.name === 'string') return frame
}

export function connectionOf(node: CanvasNode, id: string): Connection {
    const saved = canvasStyle(node).connections?.[id]
    return {
        label: typeof saved?.label === 'string' ? saved.label.slice(0, 64) : '',
        color: /^#[0-9a-f]{6}$/i.test(saved?.color ?? '') ? saved!.color : '#8392a5',
        dashed: saved?.dashed === true,
        arrow: saved && ['none', 'reverse', 'both'].includes(saved.arrow) ? saved.arrow : 'forward',
    }
}

type Box = Pick<CanvasNode, 'x' | 'y' | 'w' | 'h'>

// Stop at the boundary. An arrow pointing at the centre is covered by its node.
export function perimeter(from: Box, towards: Box) {
    const x = from.x + from.w / 2
    const y = from.y + from.h / 2
    const dx = towards.x + towards.w / 2 - x
    const dy = towards.y + towards.h / 2 - y
    const ratio = Math.max(1, 2 * Math.abs(dx) / Math.max(1, from.w), 2 * Math.abs(dy) / Math.max(1, from.h))
    return { x: x + dx / ratio, y: y + dy / ratio }
}

export function framesOf(nodes: CanvasNode[]) {
    const frames = new Map<string, Frame & { members: CanvasNode[] }>()
    for (const node of nodes) {
        const frame = frameOf(node)
        if (!frame) continue
        const existing = frames.get(frame.id)
        if (existing) existing.members.push(node)
        else frames.set(frame.id, { ...frame, members: [node] })
    }
    return Array.from(frames.values(), frame => {
        const x = Math.min(...frame.members.map(node => node.x)) - 24
        const y = Math.min(...frame.members.map(node => node.y)) - 56
        const w = Math.max(...frame.members.map(node => node.x + node.w)) - x + 24
        const h = Math.max(...frame.members.map(node => node.y + node.h)) - y + 24
        return { ...frame, x, y, w, h }
    })
}

export const layouts = ['Grid', 'Hierarchy', 'Radial'] as const
export type Layout = typeof layouts[number]

export function arrangeNodes(canvas: Pick<Canvas, 'nodes' | 'edges'>, layout: Layout) {
    if (!canvas.nodes.length) return []
    const grouped = new Map<string, CanvasNode[]>()
    const units = new Map<string, string>()
    for (const node of canvas.nodes) {
        const frame = frameOf(node)
        const unit = frame ? 'frame:' + frame.id : node.id
        units.set(node.id, unit)
        const members = grouped.get(unit)
        if (members) members.push(node)
        else grouped.set(unit, [node])
    }

    const cellW = Math.max(...canvas.nodes.map(node => node.w)) + 96
    const cellH = Math.max(...canvas.nodes.map(node => node.h)) + 112
    const stride = Math.ceil(Math.sqrt(Math.max(...Array.from(grouped.values(), members => members.length))))
    const width = cellW * stride + 48
    const height = cellH * stride + 48
    const count = grouped.size
    const columns = Math.ceil(Math.sqrt(count))
    const positions = new Map<string, { x: number; y: number }>()

    if (layout === 'Hierarchy') {
        const nodes = new Map(canvas.nodes.map(node => [node.id, node]))
        const incoming = new Set<string>()
        const children = new Map<string, string[]>()
        for (const edge of canvas.edges) {
            let from = units.get(edge.from_node)
            let to = units.get(edge.to_node)
            if (!from || !to || from === to) continue
            const source = nodes.get(edge.from_node)
            if (source && connectionOf(source, edge.id).arrow === 'reverse') [from, to] = [to, from]
            incoming.add(to)
            if (!children.has(from)) children.set(from, [])
            children.get(from)!.push(to)
        }
        // Every component needs a root, including cycles where no node has
        // zero inbound links. A visited set also bounds traversal of cycles.
        const queue = [...grouped.keys()].filter(id => !incoming.has(id)).map(id => ({ id, level: 0 }))
        const seen = new Set(queue.map(row => row.id))
        const rows: string[][] = []
        const traverse = () => {
            for (let index = 0; index < queue.length; index++) {
                const { id, level } = queue[index]
                const row = rows[level] ??= []
                row.push(id)
                for (const child of children.get(id) ?? []) {
                    if (seen.has(child)) continue
                    seen.add(child)
                    queue.push({ id: child, level: level + 1 })
                }
            }
            queue.length = 0
        }
        traverse()
        for (const unit of grouped.keys()) {
            if (!seen.has(unit)) {
                seen.add(unit)
                queue.push({ id: unit, level: 0 })
                traverse()
            }
        }
        rows.forEach((row, level) => row.forEach((id, index) => {
            positions.set(id, { x: (index - (row.length - 1) / 2) * width, y: level * height })
        }))
    } else {
        const radius = Math.hypot(width, height) / (2 * Math.sin(Math.PI / Math.max(2, count)))
        Array.from(grouped.keys()).forEach((id, index) => {
            const angle = index * 2 * Math.PI / count
            positions.set(id, layout === 'Radial' && count > 1
                ? { x: radius * Math.cos(angle), y: radius * Math.sin(angle) }
                : { x: (index % columns) * width, y: Math.floor(index / columns) * height })
        })
    }
    return Array.from(grouped, ([unit, members]) => {
        const origin = positions.get(unit)!
        const across = Math.ceil(Math.sqrt(members.length))
        return members.map((node, index) => ({
            id: node.id,
            x: Math.round(origin.x + (index % across) * cellW),
            y: Math.round(origin.y + Math.floor(index / across) * cellH),
        }))
    }).flat()
}
