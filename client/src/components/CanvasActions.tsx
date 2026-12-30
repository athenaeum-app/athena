import { createSignal, For, Match, onMount, Show, Switch, type Component } from 'solid-js'
import { api, type Canvas } from '../api'
import { canSendToCanvas, collect, collectionBody, entityKey, extendGraph, setCanvasAction, type CanvasAction, type Connection } from '../canvasActions'
import { getRelationships, type RelatedEntity, type Relationships } from '../relationships'
import { Modal } from './Modal'

const button = 'rounded-lg px-3 py-2 text-sm font-bold transition-colors enabled:cursor-pointer disabled:cursor-not-allowed disabled:opacity-50'
const action = button + ' bg-element-accent text-main enabled:hover:bg-element-lighter'
const primary = button + ' bg-main text-element-matte enabled:hover:opacity-90'

export const ConnectionsButton: Component<RelatedEntity> = props => (
    <button type="button" title="Connections and Canvas" aria-label={'Connections for ' + props.title}
        class="text-sub hover:bg-element-accent inline-flex size-8 shrink-0 cursor-pointer items-center justify-center self-center rounded-full"
        onPointerDown={event => event.stopPropagation()}
        onClick={event => {
            event.stopPropagation()
            setCanvasAction({ mode: 'links', entities: [{ ...props }] })
        }}>
        <span class="material-symbols-outlined text-lg">hub</span>
    </button>
)

export const CanvasActions: Component<{ action: CanvasAction; navigate: (entity: RelatedEntity) => void }> = props => {
    const root = props.action.entities[0]
    const [mode, setMode] = createSignal(props.action.mode)
    const [items, setItems] = createSignal(props.action.entities)
    const [connections, setConnections] = createSignal<Connection[]>([])
    const [relations, setRelations] = createSignal<Relationships>({ incoming: [], outgoing: [] })
    const [canvases, setCanvases] = createSignal<Canvas[]>([])
    const [busy, setBusy] = createSignal(false)
    const [error, setError] = createSignal('')
    const [title, setTitle] = createSignal(items().length > 1 ? items().length + ' Moments' : root.title || 'Untitled canvas')
    const [query, setQuery] = createSignal('')
    const [selected, setSelected] = createSignal(root)
    const [expanded, setExpanded] = createSignal<string[]>([])
    const close = () => { if (!busy()) setCanvasAction(undefined) }
    const run = async (task: () => Promise<void>) => {
        if (busy()) return
        setBusy(true)
        setError('')
        try { await task() }
        catch (error) { setError(error instanceof Error ? error.message : 'Could not complete the request.') }
        finally { setBusy(false) }
    }
    const destinations = () => canvases()
        .filter(canvas => !items().some(item => item.kind === 'canvas' && item.id === canvas.id))
        .filter(canvas => canvas.title.toLowerCase().includes(query().trim().toLowerCase()))
        .sort((left, right) => right.updated_at.localeCompare(left.updated_at))
    const choose = () => run(async () => {
        setMode('collect')
        setCanvases(await api.listCanvases() ?? [])
    })
    onMount(() => {
        if (mode() === 'collect') void choose()
        else void run(async () => { setRelations(await getRelationships(root.kind, root.id)) })
    })
    const expand = (entity: RelatedEntity, outgoingOnly = false) => run(async () => {
        const related = entityKey(entity) === entityKey(root) ? relations() : await getRelationships(entity.kind, entity.id)
        const graph = extendGraph(items(), connections(), entity, outgoingOnly ? [] : related.incoming, related.outgoing)
        setItems(graph.entities)
        setConnections(graph.connections)
        setExpanded(previous => [...previous, entityKey(entity)])
        setMode('explore')
    })
    const hide = (entity: RelatedEntity) => {
        const key = entityKey(entity)
        const edges = connections().filter(edge => edge.from !== key && edge.to !== key)
        const visible = new Set([entityKey(root)])
        // Keep a branch if a second path still connects it to the root.
        for (const current of visible) {
            for (const edge of edges) {
                if (edge.from === current) visible.add(edge.to)
                if (edge.to === current) visible.add(edge.from)
            }
        }
        setItems(items().filter(item => visible.has(entityKey(item))))
        setConnections(edges.filter(edge => visible.has(edge.from)))
        setExpanded([])
        setSelected(root)
    }
    const save = (destination?: Canvas) => run(async () => {
        const canvas = await collect(collectionBody(items(), connections(), title().trim(), destination))
        props.navigate({ kind: 'canvas', id: canvas.id, title: canvas.title })
    })
    const position = (key: string) => {
        const index = items().findIndex(item => entityKey(item) === key)
        if (index <= 0) return { x: 300, y: 175 }
        const angle = Math.PI * 2 * (index - 1) / (items().length - 1)
        return { x: 300 + Math.cos(angle) * 223, y: 175 + Math.sin(angle) * 148 }
    }
    return (
        <Modal layer="top" onClose={close} class="p-3">
            <section role="dialog" aria-label="Connections and Canvas" class="bg-element-matte text-main border-element-accent flex max-h-[88dvh] w-full max-w-xl flex-col overflow-hidden rounded-2xl border shadow-xl">
                <header class="border-element-accent flex items-center justify-between gap-3 border-b p-4">
                    <h2 class="truncate font-serif text-xl font-semibold">{mode() === 'links' ? root.title : mode() === 'explore' ? 'Explore in Canvas' : 'Add to Canvas'}</h2>
                    <button disabled={busy()} aria-label="Close connections" class="material-symbols-outlined text-sub" onClick={close}>close</button>
                </header>
                <Show when={error()}><p role="alert" class="text-danger px-4 pt-3 text-sm">{error()}</p></Show>
                <div class="flex flex-col gap-3 overflow-y-auto p-4">
                    <Show when={busy()}><p role="status" class="text-sub text-sm">Working...</p></Show>
                    <Switch>
                        <Match when={mode() === 'links'}>
                            <Show when={canSendToCanvas()}>
                                <div class="flex flex-wrap gap-2">
                                    <button class={primary} disabled={busy()} onClick={choose}>Add to Canvas</button>
                                    <button class={action} disabled={busy() || !!error()} onClick={() => expand(root)}>Explore in Canvas</button>
                                    <Show when={root.kind === 'project' && relations().outgoing.length}>
                                        <button disabled={busy()} class={action} onClick={() => expand(root, true)}>Create from Project</button>
                                    </Show>
                                </div>
                            </Show>
                            <For each={['incoming', 'outgoing'] as const}>{direction => (
                                <section>
                                    <h3 class="text-sub py-2 text-xs font-bold uppercase tracking-widest">{direction === 'incoming' ? 'Referenced in' : 'References'}</h3>
                                    <For each={relations()[direction]} fallback={<Show when={!busy() && !error()}><p class="text-sub text-sm">None yet</p></Show>}>{entity => (
                                        <button class="hover:bg-element-accent flex w-full items-center gap-3 rounded-lg p-2 text-left" onClick={() => props.navigate(entity)}>
                                            <span class="text-highlight-strongest text-xs uppercase">{entity.kind}</span>
                                            <span class="truncate">{entity.title}</span>
                                            <span class="material-symbols-outlined text-sub ml-auto text-base">arrow_forward</span>
                                        </button>
                                    )}</For>
                                </section>
                            )}</For>
                        </Match>
                        <Match when={mode() === 'explore'}>
                            <svg viewBox="0 0 600 350" class="bg-element w-full shrink-0 rounded-xl" aria-label="Relationships">
                                <For each={connections()}>{edge => <line x1={position(edge.from).x} y1={position(edge.from).y} x2={position(edge.to).x} y2={position(edge.to).y} stroke="currentColor" opacity=".3" />}</For>
                                <For each={items()}>{item => (
                                    <g transform={`translate(${position(entityKey(item)).x} ${position(entityKey(item)).y})`} onClick={() => setSelected(item)} class="cursor-pointer">
                                        <title>{item.title}</title>
                                        <rect x="-67" y="-18" width="134" height="36" rx="9" class="fill-element-matte stroke-current" classList={{'text-highlight': entityKey(item) === entityKey(selected())}} />
                                        <text text-anchor="middle" y="5" fill="currentColor" font-size="14">{item.title.slice(0, 16)}</text>
                                    </g>
                                )}</For>
                            </svg>
                            <select aria-label="Explore entity" class="bg-element w-full rounded-lg p-2" value={entityKey(selected())} onChange={event => setSelected(items()[event.currentTarget.selectedIndex])}>
                                <For each={items()}>{item => <option value={entityKey(item)}>{item.kind} / {item.title}</option>}</For>
                            </select>
                            <div class="flex flex-wrap gap-2">
                                <button class={action} disabled={busy() || expanded().includes(entityKey(selected()))} onClick={() => expand(selected())}>Expand</button>
                                <button class={action} disabled={busy() || entityKey(selected()) === entityKey(root)} onClick={() => hide(selected())}>Hide branch</button>
                                <button class={primary} disabled={busy()} onClick={choose}>Save to Canvas ({items().length})</button>
                            </div>
                        </Match>
                        <Match when={mode() === 'collect'}>
                            <p class="text-sub text-sm">{items().length === 1 ? root.title : items().length + ' references'}</p>
                            <div class="flex flex-col gap-2 sm:flex-row">
                                <input class="bg-element min-w-0 flex-1 rounded-lg border border-element-accent px-3 py-2" aria-label="New Canvas name" placeholder="New Canvas name" value={title()} onInput={event => setTitle(event.currentTarget.value)} />
                                <button class={primary} disabled={busy() || !title().trim()} onClick={() => save()}>New Canvas</button>
                            </div>
                            <Show when={canvases().length > 0}>
                                <h3 class="text-sub mt-2 text-xs font-bold uppercase tracking-widest">Recent Canvases</h3>
                                <input class="bg-element rounded-lg px-3 py-2" placeholder="Search all Canvases" value={query()} onInput={event => setQuery(event.currentTarget.value)} />
                                <For each={destinations()} fallback={<p class="text-sub text-sm">No matching Canvases</p>}>{canvas => (
                                    <button class={action + ' truncate text-left'} disabled={busy()} onClick={() => save(canvas)}>{canvas.title}</button>
                                )}</For>
                            </Show>
                        </Match>
                    </Switch>
                </div>
            </section>
        </Modal>
    )
}
