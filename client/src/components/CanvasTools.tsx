import { createMemo, createResource, createSignal, For, Show, type Component } from 'solid-js'
import { type Canvas, type CanvasNode } from '../api'
import { useUI } from '../ui'
import { canvasStyle, frameOf, framesOf, layouts, perimeter, type Connection, type Layout } from '../canvasGeometry'
import { canvasTitles, downloadCanvas, exportFormats, nodeTitle } from '../canvasExport'
import { boardBounds } from './CanvasThumbnail'
import { PickerDialog } from './Modal'

const button = 'text-main bg-element hover:bg-element-accent border-element-accent rounded-lg border px-3 py-2 text-sm disabled:opacity-40 enabled:cursor-pointer'
const input = 'bg-element text-main border-element-accent min-w-0 w-full rounded-lg border p-2 text-sm'
const heading = 'text-sub text-xs font-bold uppercase tracking-wider'

export const FrameEditor: Component<{
    nodes: CanvasNode[]
    selection: string[]
    onClose: () => void
    onFrame: (name: string, ids: string[]) => void
}> = props => {
    const [selected, setSelected] = createSignal(new Set(props.selection))
    const [name, setName] = createSignal('')
    const [query, setQuery] = createSignal('')
    const [titles] = createResource(() => props.nodes, canvasTitles)
    const title = (node: CanvasNode) => nodeTitle(node, titles() ?? new Map())
    const matches = createMemo(() => {
        const search = query().trim().toLowerCase()
        return props.nodes.filter(node =>
            [title(node), node.kind, frameOf(node)?.name].join(' ').toLowerCase().includes(search))
    })
    const hasFrame = () => props.nodes.some(node => selected().has(node.id) && frameOf(node))
    const toggle = (id: string) => {
        const next = new Set(selected())
        if (next.has(id)) next.delete(id)
        else next.add(id)
        setSelected(next)
    }
    return (
        <PickerDialog title="Group nodes in a Frame" onClose={props.onClose}>
            <form class="text-main flex max-h-[75dvh] flex-col gap-3 overflow-y-auto text-sm" onSubmit={event => {
                event.preventDefault()
                if (name().trim() && selected().size) props.onFrame(name().trim(), [...selected()])
            }}>
                <p class="text-sub">Name the Frame and choose its nodes. Use the arrow beside its name to collapse or expand it.</p>
                <input class={input} placeholder="Frame name" aria-label="Frame name" maxlength={48} value={name()}
                    onInput={event => setName(event.currentTarget.value)} />
                <div class="flex items-center justify-between">
                    <h4 class={heading} aria-live="polite">{selected().size} selected</h4>
                    <button type="button" class="text-sub hover:text-main cursor-pointer disabled:opacity-40"
                        disabled={!selected().size} onClick={() => setSelected(new Set<string>())}>Clear selection</button>
                </div>
                <input class={input} type="search" placeholder="Find nodes" aria-label="Find nodes" value={query()}
                    onInput={event => setQuery(event.currentTarget.value)} />
                <div class="border-element-accent min-h-16 max-h-[32dvh] overflow-y-auto rounded-lg border">
                    <For each={matches()} fallback={<p class="text-sub p-3">{props.nodes.length ? 'No matching nodes.' : 'Add some nodes to your Canvas first.'}</p>}>
                        {node => <label class="hover:bg-element-accent flex cursor-pointer items-center gap-3 px-3 py-2.5">
                            <input type="checkbox" class="h-4 w-4 shrink-0" checked={selected().has(node.id)} onChange={() => toggle(node.id)} />
                            <span class="min-w-0">
                                <span class="block truncate">{title(node)}</span>
                                <Show when={frameOf(node)}>{frame => <span class="text-sub block truncate text-xs">In {frame().name}</span>}</Show>
                            </span>
                        </label>}
                    </For>
                </div>
                <Show when={hasFrame()}>
                    <p class="text-sub text-xs">Grouping moves selected nodes out of their current Frames.</p>
                </Show>
                <div class="flex flex-wrap justify-end gap-2">
                    <Show when={hasFrame()}>
                        <button class={button + ' mr-auto'} type="button" onClick={() => props.onFrame('', [...selected()])}>Ungroup</button>
                    </Show>
                    <button class={button} type="button" onClick={props.onClose}>Cancel</button>
                    <button class={button} disabled={!name().trim() || !selected().size}>Group</button>
                </div>
            </form>
        </PickerDialog>
    )
}

export const CanvasTools: Component<{
    canvas: Canvas
    selection: string[]
    canManage: boolean
    onClose: () => void
    onFocus: (node: CanvasNode) => void
    onFrame: (name: string) => void
    onChooseNodes: () => void
    onLayout: (layout: Layout) => void
}> = props => {
    const ui = useUI()
    const [query, setQuery] = createSignal('')
    const [frameName, setFrameName] = createSignal('')
    const [exporting, setExporting] = createSignal(false)
    const [titles] = createResource(() => props.canvas.nodes, canvasTitles)
    const title = (node: CanvasNode) => nodeTitle(node, titles() ?? new Map())
    const results = createMemo(() => {
        const text = query().trim().toLowerCase()
        if (!text) return []
        return props.canvas.nodes.filter(node => {
            const labels = Object.values(canvasStyle(node).connections ?? {}).map(edge => edge?.label)
            return [node.kind, title(node), frameOf(node)?.name, ...labels].join(' ').toLowerCase().includes(text)
        })
    })
    const download = async (format: typeof exportFormats[number]) => {
        setExporting(true)
        try {
            await downloadCanvas(props.canvas, format, titles() ?? new Map())
        } catch {
            ui.toast('Could not export this Canvas.', 'error')
        } finally {
            setExporting(false)
        }
    }
    return (
        <PickerDialog title="Canvas tools" onClose={props.onClose}>
            <div class="flex max-h-[70dvh] flex-col gap-4 overflow-y-auto">
                <div>
                    <input class={input} type="search" placeholder="Search nodes, frames and connections" value={query()}
                        onInput={event => setQuery(event.currentTarget.value)}
                        onKeyDown={event => { if (event.key === 'Enter' && results()[0]) props.onFocus(results()[0]) }} />
                    <Show when={query().trim()}>
                        <div class="mt-1 max-h-36 overflow-y-auto">
                            <For each={results()} fallback={<div class="text-sub p-2 text-sm">{titles.loading ? 'Searching...' : 'No matching nodes'}</div>}>
                                {node => <button class="text-main hover:bg-element block w-full cursor-pointer truncate rounded p-2 text-left text-sm"
                                    onClick={() => props.onFocus(node)}>{title(node)}</button>}
                            </For>
                        </div>
                    </Show>
                </div>
                <Show when={props.canManage}>
                    <div>
                        <div class="flex items-center justify-between">
                            <h4 class={heading}>Frame selection ({props.selection.length})</h4>
                            <button class={button} onClick={props.onChooseNodes}>Choose nodes</button>
                        </div>
                        <Show when={props.selection.length} fallback={<p class="text-sub mt-1 text-xs">Choose nodes here or Shift-click them on the Canvas to group them in a collapsible Frame.</p>}>
                            <form class="mt-2 flex gap-1" onSubmit={event => {
                                event.preventDefault()
                                if (frameName().trim()) props.onFrame(frameName().trim())
                            }}>
                                <input class={input} placeholder="Frame name" maxlength={48} value={frameName()} onInput={event => setFrameName(event.currentTarget.value)} />
                                <button class={button} disabled={!frameName().trim()}>Group</button>
                                <Show when={props.canvas.nodes.some(node => props.selection.includes(node.id) && frameOf(node))}>
                                    <button class={button} type="button" onClick={() => props.onFrame('')}>Ungroup</button>
                                </Show>
                            </form>
                        </Show>
                    </div>
                    <div>
                        <h4 class={heading}>Arrange all nodes</h4>
                        <div class="mt-2 flex flex-wrap gap-2">
                            <For each={layouts}>{layout => <button class={button} disabled={!props.canvas.nodes.length} onClick={() => props.onLayout(layout)}>{layout}</button>}</For>
                        </div>
                    </div>
                </Show>
                <div>
                    <h4 class={heading}>Export Canvas</h4>
                    <p class="text-sub mt-1 text-xs">Includes all frames, even collapsed ones. References show their titles.</p>
                    <div class="mt-2 flex gap-2">
                        <For each={exportFormats}>{format => <button class={button} disabled={titles.loading || exporting() || !props.canvas.nodes.length}
                            onClick={() => void download(format)}>{format}</button>}</For>
                    </div>
                </div>
            </div>
        </PickerDialog>
    )
}

export const ConnectionEditor: Component<{
    connection: Connection
    onChange: (value: Connection) => void
    onSave: (value: Connection) => void
    onClose: () => void
    onRemove: () => void
}> = props => {
    const draft = () => props.connection
    const patch = (change: Partial<Connection>) => props.onChange({ ...draft(), ...change })
    return (
        <PickerDialog title="Edit connection" onClose={props.onClose}>
            <form class="text-main flex flex-col gap-3 text-sm" onSubmit={event => {
                event.preventDefault()
                props.onSave({ ...draft(), label: draft().label.trim() })
            }}>
                {/* The dialog can cover the connection being edited, especially
                    on a phone. Draw the same line here at a readable scale. */}
                <svg role="img" aria-label="Connection preview" viewBox="0 0 360 74"
                    class="bg-element border-element-accent w-full rounded-lg border">
                    <rect x="10" y="30" width="30" height="28" rx="6" fill="var(--color-sub)" opacity="0.5" />
                    <rect x="320" y="30" width="30" height="28" rx="6" fill="var(--color-sub)" opacity="0.5" />
                    <CanvasLine connection={draft()} from={{ x: 10, y: 30, w: 30, h: 28 }} to={{ x: 320, y: 30, w: 30, h: 28 }} />
                </svg>
                <label>Label
                    <input class={input} maxlength={64} list="canvas-relations" placeholder="How are these connected?"
                        value={draft().label} onInput={event => patch({ label: event.currentTarget.value })} />
                    <datalist id="canvas-relations">
                        <For each={['depends on', 'supports', 'contradicts', 'related to', 'derived from']}>{label => <option value={label} />}</For>
                    </datalist>
                </label>
                <div class="flex items-center gap-3">
                    <select class={input} aria-label="Arrow" value={draft().arrow} onChange={event => patch({ arrow: event.currentTarget.value as Connection['arrow'] })}>
                        <option value="forward">Forward</option><option value="reverse">Reverse</option>
                        <option value="both">Both ends</option><option value="none">No arrow</option>
                    </select>
                    <input type="color" aria-label="Line colour" value={draft().color} onInput={event => patch({ color: event.currentTarget.value })} />
                    <label class="flex gap-1"><input type="checkbox" checked={draft().dashed} onChange={event => patch({ dashed: event.currentTarget.checked })} />Dashed</label>
                </div>
                <div class="flex justify-between gap-2">
                    <button class="text-red-400 cursor-pointer" type="button" onClick={props.onRemove}>Remove connection</button>
                    <button class={button}>Save</button>
                </div>
            </form>
        </PickerDialog>
    )
}

export const CanvasLine: Component<{
    connection: Connection
    from: Pick<CanvasNode, 'x' | 'y' | 'w' | 'h'>
    to: Pick<CanvasNode, 'x' | 'y' | 'w' | 'h'>
    highlighted?: boolean
    onEdit?: () => void
}> = props => {
    const style = () => props.connection
    const start = createMemo(() => perimeter(props.from, props.to))
    const end = createMemo(() => perimeter(props.to, props.from))
    return (
        <g style={{ 'pointer-events': props.onEdit ? 'auto' : 'none', cursor: props.onEdit ? 'pointer' : 'default' }}
            onPointerDown={event => event.stopPropagation()} onClick={() => props.onEdit?.()}>
            <title>{props.onEdit ? 'Edit connection' : style().label}</title>
            <line x1={start().x} y1={start().y} x2={end().x} y2={end().y}
                stroke={props.highlighted ? 'var(--color-highlight-strongest)' : style().color}
                stroke-dasharray={style().dashed ? '7 4' : 'none'} stroke-width={props.highlighted ? 3 : 2}
                marker-start={['reverse', 'both'].includes(style().arrow) ? 'url(#canvas-arrow)' : undefined}
                marker-end={['forward', 'both'].includes(style().arrow) ? 'url(#canvas-arrow)' : undefined} />
            <Show when={props.onEdit}>
                <line x1={start().x} y1={start().y} x2={end().x} y2={end().y} stroke="transparent" stroke-width="18" />
            </Show>
            <Show when={style().label}>
                <text x={(start().x + end().x) / 2} y={(start().y + end().y) / 2 - 5} font-size="13"
                    stroke="var(--color-element)" stroke-width="5" fill="var(--color-main)" text-anchor="middle"
                    style={{ 'paint-order': 'stroke' }}>{style().label}</text>
            </Show>
        </g>
    )
}

export const CanvasFrames: Component<{
    nodes: CanvasNode[]
    collapsed: Set<string>
    onToggle: (id: string) => void
    onSelect: (ids: string[]) => void
}> = props => (
    <For each={framesOf(props.nodes)}>{frame =>
        <div class="border-highlight/60 bg-highlight/5 pointer-events-none absolute rounded-xl border-2 border-dashed"
            style={{ left: frame.x + 'px', top: frame.y + 'px', width: Math.max(170, frame.w) + 'px', height: (props.collapsed.has(frame.id) ? 42 : frame.h) + 'px' }}>
            <div class="bg-element-matte text-main pointer-events-auto flex h-9 items-center rounded-t-xl text-sm"
                onPointerDown={event => event.stopPropagation()}>
                <button class="material-symbols-outlined shrink-0 cursor-pointer px-2"
                    aria-label={props.collapsed.has(frame.id) ? 'Expand frame' : 'Collapse frame'}
                    onClick={() => props.onToggle(frame.id)}>{props.collapsed.has(frame.id) ? 'chevron_right' : 'expand_more'}</button>
                <button class="min-w-0 flex-1 cursor-pointer truncate text-left font-bold" title="Select frame"
                    onClick={() => props.onSelect(frame.members.map(node => node.id))}>{frame.name}</button>
                <span class="text-sub px-2 text-xs">{frame.members.length}</span>
            </div>
        </div>
    }</For>
)

export const CanvasMap: Component<{
    canvas: Canvas
    viewport: { x: number; y: number; w: number; h: number }
    onCenter: (x: number, y: number) => void
}> = props => {
    const bounds = createMemo(() => boardBounds(props.canvas.nodes))
    return (
        <Show when={bounds()}>{box =>
            <svg class="bg-element-matte border-element-accent absolute top-14 right-3 z-10 h-24 w-36 cursor-crosshair overflow-hidden rounded-lg border shadow-lg lg:h-32 lg:w-48"
                role="img" aria-label="Canvas mini-map" viewBox={`${box().x} ${box().y} ${box().w} ${box().h}`}
                onClick={event => {
                    const transform = event.currentTarget.getScreenCTM()
                    if (!transform) return
                    const point = new DOMPoint(event.clientX, event.clientY).matrixTransform(transform.inverse())
                    props.onCenter(point.x, point.y)
                }}>
                <For each={props.canvas.nodes}>{node =>
                    <rect x={node.x} y={node.y} width={node.w} height={node.h} rx={8}
                        fill={/^#[0-9a-f]{6}$/i.test(canvasStyle(node).color ?? '') ? canvasStyle(node).color : 'var(--color-sub)'} opacity="0.7" />
                }</For>
                <rect x={props.viewport.x} y={props.viewport.y} width={props.viewport.w} height={props.viewport.h}
                    stroke="var(--color-highlight-strongest)" stroke-width="2" vector-effect="non-scaling-stroke" fill="var(--color-highlight)" fill-opacity="0.12" />
            </svg>
        }</Show>
    )
}
