import { createEffect, createMemo, createSignal, For, on, Show } from 'solid-js'
import { Portal } from 'solid-js/web'
import { api, type MomentFilters, type MomentTagChange, type SelectedMoment, type Tag } from '../api'
import { canSendToCanvas, sendToCanvas } from '../canvasActions'
import { useUI } from '../ui'
import { PickerDialog } from './Modal'

interface SelectionProps {
    selectionFilters?: MomentFilters
    canEditMoment: (moment: SelectedMoment) => boolean
    tags: Tag[]
    onTagsChanged?: () => void
}

const tagFormat = 'application/x-athena-tag'
const actionClass = 'px-2 py-1.5 rounded-md bg-element-accent text-main hover:text-highlight-strongest cursor-pointer disabled:opacity-50 disabled:cursor-default'

export function createMomentSelection(props: SelectionProps, visible: () => SelectedMoment[]) {
    const ui = useUI()
    const [active, setActive] = createSignal(false)
    const [selected, setSelected] = createSignal(new Map<string, SelectedMoment>())
    const [busy, setBusy] = createSignal(false)
    const [lastChanges, setLastChanges] = createSignal<MomentTagChange[]>([])
    const [panelOpen, setPanelOpen] = createSignal(false)
    const [dragTarget, setDragTarget] = createSignal('')
    const targets = createMemo(() => [...selected().values()])
    const editable = createMemo(() => targets().filter(props.canEditMoment))
    const filterKey = createMemo(() => JSON.stringify(props.selectionFilters))
    let anchor: string | undefined
    let generation = 0

    function clear() {
        generation++
        anchor = undefined
        setSelected(new Map())
        setPanelOpen(false)
    }

    // Keep late select-all responses from re-selecting invisible targets after
    // someone changes their search, Archive, Tags or date filters.
    createEffect(on(filterKey, clear, { defer: true }))

    function toggle(moment: SelectedMoment, range: boolean) {
        if (busy()) return
        const next = new Map(selected())
        const moments = visible()
        const start = range && anchor ? moments.findIndex(item => item.id === anchor) : -1
        const end = moments.findIndex(item => item.id === moment.id)
        if (start >= 0 && end >= 0) {
            for (const item of moments.slice(Math.min(start, end), Math.max(start, end) + 1)) next.set(item.id, item)
        } else {
            if (next.has(moment.id)) next.delete(moment.id)
            else next.set(moment.id, moment)
            anchor = moment.id
        }
        setSelected(next)
    }

    function start(moment?: SelectedMoment) {
        clear()
        setActive(true)
        if (moment) toggle(moment, false)
    }

    function cancel() {
        clear()
        setActive(false)
    }

    async function run(action: () => Promise<void>) {
        if (busy()) return
        setBusy(true)
        try {
            await action()
        } catch (error) {
            ui.toast(error instanceof Error ? error.message : 'Could not complete the action.', 'error')
        } finally {
            setBusy(false)
        }
    }

    const selectAll = () => run(async () => {
        const requestGeneration = generation
        const moments = await api.selectMoments(props.selectionFilters)
        if (generation !== requestGeneration) return
        anchor = undefined
        setSelected(new Map(moments.map(moment => [moment.id, moment])))
        if (!moments.length) ui.toast('No matching Moments.')
    })

    const apply = (moments: SelectedMoment[], tags: string[], remove: boolean) => run(async () => {
        if (!moments.length || !tags.length) return
        const { changes } = await api.applyMomentTags(moments.map(moment => moment.id), tags, remove)
        setPanelOpen(false)
        if (!changes.length) {
            ui.toast('These Moments already match your Tag choices.')
            return
        }
        setLastChanges(changes)
        cancel()
        props.onTagsChanged?.()
    })

    const undo = () => run(async () => {
        await api.undoMomentTags(lastChanges())
        setLastChanges([])
        props.onTagsChanged?.()
        ui.toast('Tag changes undone.', 'success')
    })

    function dropHandlers(moment: SelectedMoment) {
        return {
            onDragOver(event: DragEvent) {
                if (!event.dataTransfer?.types.includes(tagFormat) || busy() || !props.canEditMoment(moment)) return
                event.preventDefault()
                event.dataTransfer.dropEffect = 'copy'
                setDragTarget(moment.id)
            },
            onDragLeave(event: DragEvent) {
                if (!(event.currentTarget as HTMLElement).contains(event.relatedTarget as Node | null)) setDragTarget('')
            },
            onDrop(event: DragEvent) {
                setDragTarget('')
                const tagId = event.dataTransfer?.getData(tagFormat)
                if (!tagId || !props.tags.some(tag => tag.id === tagId) || !props.canEditMoment(moment)) return
                event.preventDefault()
                const items = selected().has(moment.id) ? editable() : [moment]
                void apply(items, [tagId], false)
            },
        }
    }

    const highlighted = (id: string) => dragTarget() === id ||
        (selected().has(dragTarget()) && selected().has(id) && props.canEditMoment(selected().get(id)!))

    const send = (moments: SelectedMoment[]) =>
        sendToCanvas(moments.map(moment => ({ kind: 'moment' as const, id: moment.id, title: moment.title })))

    function TagPanel() {
        const [query, setQuery] = createSignal('')
        const [checked, setChecked] = createSignal<string[]>([])
        const matching = () => props.tags.filter(tag => tag.name.toLowerCase().includes(query().trim().toLowerCase()))
        const disabled = () => busy() || !checked().length || !editable().length
        return (
            <Portal>
                <PickerDialog title={`Edit Tags on ${editable().length} Moments`} onClose={() => setPanelOpen(false)}>
                    <input class="w-full rounded-md bg-element border border-element-accent text-main p-2 text-sm"
                        placeholder="Find a Tag" onInput={event => setQuery(event.currentTarget.value)} />
                    <div class="my-3 max-h-[45dvh] overflow-y-auto">
                        <For each={matching()} fallback={<p class="text-sm text-sub p-2">No matching Tags.</p>}>
                            {tag => (
                                <label class="flex gap-2 items-center py-2 text-main text-sm hover:bg-element cursor-pointer">
                                    <input type="checkbox" checked={checked().includes(tag.id)} class="accent-highlight-strongest"
                                        onChange={event => setChecked(event.currentTarget.checked
                                            ? [...checked(), tag.id] : checked().filter(id => id !== tag.id))} />
                                    <span class="rounded-full size-3 shrink-0" style={{ background: tag.color }} />
                                    <span class="break-all">{tag.name}</span>
                                </label>
                            )}
                        </For>
                    </div>
                    <div class="flex justify-between gap-2 items-center text-sm text-sub">
                        <span>{checked().length} chosen</span>
                        <button type="button" class={actionClass} disabled={disabled()} onClick={() => apply(editable(), checked(), true)}>Remove Tags</button>
                        <button type="button" class={actionClass} disabled={disabled()} onClick={() => apply(editable(), checked(), false)}>Add Tags</button>
                    </div>
                </PickerDialog>
            </Portal>
        )
    }

    const changedCount = createMemo(() => new Set(lastChanges().map(change => change.moment_id)).size)
    const Toolbar = () => (
        <>
            <Show when={active()}>
                <div class="sticky top-0 z-10 w-full bg-element-matte rounded-xl border border-element-accent p-2 text-xs font-semibold text-main">
                    <div class="flex flex-wrap gap-1 items-center">
                        <span aria-live="polite" class="px-1">{selected().size} selected</span>
                        <button class={actionClass} disabled={busy()} onClick={selectAll}>Select all results</button>
                        <button class={actionClass} disabled={busy() || !selected().size} onClick={clear}>Clear</button>
                        <Show when={editable().length}>
                            <button class={actionClass} disabled={busy()} onClick={() => setPanelOpen(true)}>Edit Tags</button>
                        </Show>
                        <Show when={canSendToCanvas()}>
                            <button class={actionClass} disabled={busy() || !selected().size} onClick={() => send(targets())}>Add to Canvas</button>
                        </Show>
                        <button class="px-2 py-1.5 ml-auto text-sub hover:text-main cursor-pointer" onClick={cancel}>Cancel</button>
                    </div>
                    <Show when={editable().length < selected().size}>
                        <p class="px-1 pt-1 text-sub">{selected().size - editable().length} read-only Moments will skip Tag changes.</p>
                    </Show>
                    <Show when={panelOpen()}><TagPanel /></Show>
                </div>
            </Show>
            {/* Selection closes before the Feed reloads. Keep Undo outside its
                scroll container so a change below the fold stays reversible. */}
            <Show when={changedCount()}>
                <Portal>
                    <div role="status" aria-label="Tag changes"
                        class="fixed bottom-24 left-1/2 z-20 flex w-max max-w-[94vw] -translate-x-1/2 items-center gap-2 rounded-xl border border-highlight-strong bg-element-matte py-2 pr-2 pl-4 text-sm font-semibold text-main shadow-xl lg:bottom-6">
                        <span>Updated Tags on {changedCount()} {changedCount() === 1 ? 'Moment' : 'Moments'}.</span>
                        <button type="button" class="flex shrink-0 cursor-pointer items-center gap-1 rounded-lg bg-main px-3 py-2 font-bold text-element-matte hover:opacity-90 disabled:opacity-50" disabled={busy()} onClick={undo}>
                            <span class="material-symbols-outlined" aria-hidden="true" style={{ color: 'inherit' }}>undo</span>
                            Undo
                        </button>
                        <button type="button" class="material-symbols-outlined cursor-pointer p-1" aria-label="Dismiss Tag changes" disabled={busy()} onClick={() => setLastChanges([])}>close</button>
                    </div>
                </Portal>
            </Show>
        </>
    )

    return { active, selected, toggle, start, cancel, send, dropHandlers, highlighted, Toolbar }
}
