import { createSignal } from 'solid-js'
import { request, type Canvas } from './api'
import type { RelatedEntity } from './relationships'

type Mode = 'collect' | 'links' | 'explore'
export interface CanvasAction {
    mode: Mode
    entities: RelatedEntity[]
}

export const [canvasAction, setCanvasAction] = createSignal<CanvasAction>()
export const [canSendToCanvas, setCanSendToCanvas] = createSignal(false)

export function sendToCanvas(entities: RelatedEntity[]) {
    if (entities.length && canSendToCanvas()) setCanvasAction({ mode: 'collect', entities })
}

export const entityKey = (entity: RelatedEntity) => entity.kind + ':' + entity.id
export interface Connection {
    from: string
    to: string
}

export function extendGraph(
    entities: RelatedEntity[], connections: Connection[], source: RelatedEntity,
    incoming: RelatedEntity[], outgoing: RelatedEntity[],
) {
    const byKey = new Map(entities.map(entity => [entityKey(entity), entity]))
    const edges = new Map(connections.map(edge => [JSON.stringify(edge), edge]))
    const add = (other: RelatedEntity, reverse: boolean) => {
        // Chat messages have no Embed token and remain accessible in Referenced in.
        if (other.kind === 'chat' || entityKey(other) === entityKey(source)) return
        byKey.set(entityKey(other), other)
        const edge = reverse
            ? { from: entityKey(other), to: entityKey(source) }
            : { from: entityKey(source), to: entityKey(other) }
        edges.set(JSON.stringify(edge), edge)
    }
    incoming.forEach(entity => add(entity, true))
    outgoing.forEach(entity => add(entity, false))
    return { entities: [...byKey.values()], connections: [...edges.values()] }
}

export function collectionBody(entities: RelatedEntity[], connections: Connection[], title: string, destination?: Canvas) {
    const items = [...new Map(entities.map(entity => [entityKey(entity), entity])).values()]
    const indices = new Map(items.map((entity, index) => [entityKey(entity), index]))
    const columns = Math.ceil(Math.sqrt(items.length))
    const start = (destination?.nodes ?? []).reduce((right, node) => Math.max(right, node.x + node.w + 72), 0)
    const nodes = items.map((entity, index) => ({
        kind: entity.kind + '-ref', content: entity.id,
        x: start + (index % columns) * 380, y: Math.floor(index / columns) * 300,
        w: 320, h: 240,
    }))
    const edges = connections.flatMap(edge => {
        const from = indices.get(edge.from)
        const to = indices.get(edge.to)
        return from === undefined || to === undefined ? [] : [{ from, to }]
    })
    return { title, canvas_id: destination?.id, nodes, edges }
}

export const collect = (body: ReturnType<typeof collectionBody>) =>
    request<Canvas>('/api/v1/canvases/collect', { method: 'POST', body: JSON.stringify(body) })
