import { createMemo, createSignal, For, onCleanup, onMount, Show, type Accessor, type Component } from 'solid-js'
import { Portal } from 'solid-js/web'
import {
    clearEmbedCache, createEmbedSearch, EMBED_KINDS, embedKindSpec, embedToken, parseEmbedTrigger,
    type EmbedCandidate, type EmbedKind, type EmbedTrigger,
} from '../embedSearch'
import { createListboxNav } from '../listboxNav'
import { parse } from './MomentBody'
import { PickerDialog } from './Modal'
import { api, type CanvasNode } from '../api'

export function pastedReference(value: string) {
    const parts = parse(value.trim())
    const item = parts[0]
    if (parts.length !== 1 || item?.type !== 'embed') return
    if (value.trim() === embedToken(item.kind, item.id) || value.trim() === '::agenda::') return item
}

export const ConvertNode: Component<{ node: CanvasNode; onDone: (node: CanvasNode) => void; onClose: () => void }> = (props) => {
    const source = { ...props.node }
    const moment = source.kind === 'text'
    const [destinations, setDestinations] = createSignal<{ id: string; name: string }[]>()
    const [destination, setDestination] = createSignal('')
    const [title, setTitle] = createSignal(source.content.trim().split('\n')[0].slice(0, 90))
    const [busy, setBusy] = createSignal(false)
    const [error, setError] = createSignal('')
    onMount(async () => {
        try {
            const options = moment ? await api.listArchives() : (await api.listTodos()).map((list) => ({ id: list.id, name: list.title }))
            setDestinations(options)
            setDestination(options[0]?.id ?? '')
        } catch {
            setError('Could not load destinations.')
        }
    })
    const submit = async () => {
        if (!destination() || busy()) return
        setBusy(true)
        try {
            const node = await api.convertCanvasNode(source, destination(), moment ? title().trim() : '')
            clearEmbedCache()
            props.onDone(node)
        } catch (error) {
            setError(error instanceof Error ? error.message : 'Could not convert this node.')
            setBusy(false)
        }
    }
    return (
        <PickerDialog title={moment ? 'Convert to Moment' : 'Convert to Task'} onClose={() => { if (!busy()) props.onClose() }} layer="surface" position="absolute">
            <div class="text-main flex flex-col gap-3 text-sm">
                <p class="text-sub">The node will become a live reference and keep its connections.</p>
                <Show when={moment}>
                    <input aria-label="Moment title" value={title()} placeholder="Moment title" onInput={(event) => setTitle(event.currentTarget.value)} class="bg-element rounded-md p-2" />
                </Show>
                <label>{moment ? 'Archive' : 'Todo list'}
                    <select value={destination()} onChange={(event) => setDestination(event.currentTarget.value)} class="bg-element mt-1 w-full rounded-md p-2">
                        <For each={destinations()}>{(item) => <option value={item.id}>{item.name}</option>}</For>
                    </select>
                </label>
                <Show when={destinations()?.length === 0}><p>Create {moment ? 'an Archive' : 'a Todo list'} first.</p></Show>
                <Show when={error()}><p role="alert" class="text-danger">{error()}</p></Show>
                <button disabled={!destination() || busy()} onClick={submit} class="bg-highlight-strongest self-end rounded-md px-4 py-2 text-white disabled:opacity-50">
                    {busy() ? 'Converting…' : 'Convert'}
                </button>
            </div>
        </PickerDialog>
    )
}

function createReferenceList(
    request: Accessor<{ kind: EmbedKind | null; query: string } | null>,
    canvasId: Accessor<string>,
    pick: (candidate: EmbedCandidate) => void,
    close: () => void,
) {
    const search = createEmbedSearch({ request, limitPerKind: 30 })
    const matches = createMemo(() => search.results().filter((item) => item.kind !== 'canvas' || item.id !== canvasId()))
    const nav = createListboxNav(matches, pick, close)
    const Results = () => (
        <div data-testid="canvas-reference-results" class="max-h-[min(32dvh,18rem)] overflow-y-auto overscroll-contain" ref={nav.setListRef}>
            <For each={matches()} fallback={<p class="text-sub p-3 text-sm">{search.loading() ? 'Searching…' : 'No matches'}</p>}>
                {(item, index) => (
                    <button
                        type="button"
                        class="text-main flex w-full items-center gap-2 rounded-md px-3 py-2 text-left text-sm hover:cursor-pointer"
                        classList={{ 'bg-element-accent': nav.active() === index() }}
                        onMouseEnter={() => nav.setActive(index())}
                        onMouseDown={(event) => event.preventDefault()}
                        onClick={() => pick(item)}
                    >
                        <span class="material-symbols-outlined text-highlight-strong">{embedKindSpec(item.kind).icon}</span>
                        <span class="min-w-0 flex-1">
                            <span class="block truncate font-semibold">{item.title}</span>
                            <Show when={item.sub}><span class="text-sub block truncate text-xs">{item.sub}</span></Show>
                        </span>
                        <span class="text-sub text-xs">{embedKindSpec(item.kind).label}</span>
                    </button>
                )}
            </For>
        </div>
    )
    return { Results, onKeyDown: nav.onKeyDown }
}

export const ReferencePicker: Component<{
    canvasId: string
    kind?: EmbedKind
    onPick: (item: EmbedCandidate) => void
    onClose: () => void
}> = (props) => {
    let input!: HTMLInputElement
    const [query, setQuery] = createSignal('')
    const [kind, setKind] = createSignal<EmbedKind | null>(props.kind ?? null)
    const request = () => {
        const trigger = parseEmbedTrigger('[[' + query())
        return { kind: kind() ?? trigger?.kind ?? null, query: trigger?.query ?? query() }
    }
    const { Results, onKeyDown } = createReferenceList(request, () => props.canvasId, props.onPick, props.onClose)
    onMount(() => input.focus())
    return (
        <PickerDialog title={props.kind ? 'Change reference' : 'Add reference'} onClose={props.onClose} layer="surface" position="absolute">
            <div class="mb-2 flex gap-2">
                <input ref={input} placeholder="Search references" value={query()} onInput={(event) => setQuery(event.currentTarget.value)}
                    onKeyDown={onKeyDown} class="bg-element border-element-accent text-main min-w-0 flex-1 rounded-md border px-3 py-2 text-sm" />
                <Show when={!props.kind}>
                    <select aria-label="Reference type" class="bg-element text-main max-w-[42%] rounded-md px-1 text-sm"
                        onChange={(event) => { setKind((event.currentTarget.value || null) as EmbedKind | null); input.focus() }}>
                        <option value="">All types</option>
                        <For each={EMBED_KINDS}>{(spec) => <option value={spec.kind}>{spec.label}</option>}</For>
                    </select>
                </Show>
            </div>
            <Results />
        </PickerDialog>
    )
}

// Mount only while editing. A Canvas may have hundreds of text nodes.
export const NodeAutocomplete: Component<{ textarea: HTMLTextAreaElement; canvasId: string }> = (props) => {
    const [trigger, setTrigger] = createSignal<EmbedTrigger | null>(null)
    const close = () => setTrigger(null)
    const textarea = props.textarea
    const pick = (item: EmbedCandidate) => {
        const current = trigger()
        if (!current) return
        const token = embedToken(item.kind, item.id)
        if (textarea.value.length + token.length - (textarea.selectionEnd - current.start) > textarea.maxLength) return
        textarea.setRangeText(token, current.start, textarea.selectionEnd, 'end')
        textarea.dispatchEvent(new Event('input', { bubbles: true }))
        close()
        textarea.focus()
    }
    const { Results, onKeyDown } = createReferenceList(trigger, () => props.canvasId, pick, close)
    const placement = () => {
        const rect = textarea.getBoundingClientRect()
        const width = Math.min(360, window.innerWidth - 24)
        const below = rect.bottom < window.innerHeight * 0.6
        return {
            width: width + 'px',
            left: Math.max(12, Math.min(window.innerWidth - width - 12, rect.left)) + 'px',
            top: below ? rect.bottom + 4 + 'px' : undefined,
            bottom: below ? undefined : window.innerHeight - rect.top + 4 + 'px',
        }
    }
    onMount(() => {
        const events = new AbortController()
        const options = { signal: events.signal }
        textarea.addEventListener('input', () => setTrigger(parseEmbedTrigger(textarea.value.slice(0, textarea.selectionStart))), options)
        textarea.addEventListener('pointerdown', close, options)
        textarea.addEventListener('keydown', (event) => {
            if (!trigger() || event.isComposing) return
            if (['ArrowLeft', 'ArrowRight', 'Home', 'End', 'Tab'].includes(event.key)) close()
            else onKeyDown(event)
        }, options)
        onCleanup(() => events.abort())
    })
    return (
        <Show when={trigger()}>
            <Portal>
                <div class="bg-element-matte border-element-accent fixed z-[80] rounded-xl border p-1 shadow-xl" style={placement()}>
                    <Results />
                </div>
            </Portal>
        </Show>
    )
}
