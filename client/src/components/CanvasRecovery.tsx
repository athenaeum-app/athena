import { createMemo, createResource, createSignal, For, Show, type Component } from 'solid-js'
import { api, APIError, type Canvas, type CanvasRecoverySource, type DeletedCanvas } from '../api'
import { CanvasThumbnail } from './CanvasThumbnail'
import { PickerDialog } from './Modal'

const field = 'bg-element text-main border-element-accent min-w-0 w-full rounded-lg border p-2 text-sm'
const counts = (entry: DeletedCanvas) =>
    `${entry.node_count} ${entry.node_count === 1 ? 'node' : 'nodes'}, ${entry.edge_count} ${entry.edge_count === 1 ? 'connection' : 'connections'}`
const date = (timestamp: string) => new Date(timestamp).toLocaleString()
const title = (entry: DeletedCanvas) => entry.title || 'Untitled Canvas'
const whenSaved = (entry: DeletedCanvas) => entry.deleted_at ? 'Deleted ' + date(entry.deleted_at) : 'Edited ' + date(entry.updated_at)

async function load<T>(fetchData: () => Promise<T>) {
    try {
        return { data: await fetchData() }
    } catch (error) {
        return { error: error instanceof APIError ? error.message : 'Could not reach the server.' }
    }
}

interface Choice {
    entry: DeletedCanvas
    source: CanvasRecoverySource
}

export const CanvasRecovery: Component<{
    onClose: () => void
    onRestored: (canvas: Canvas) => void
}> = props => {
    const [backup, setBackup] = createSignal('')
    const [query, setQuery] = createSignal('')
    const [choice, setChoice] = createSignal<Choice>()
    const [busy, setBusy] = createSignal(false)
    const [failure, setFailure] = createSignal('')
    const [backups] = createResource(() => load(api.listBackups))
    const [entries, { refetch }] = createResource(backup, name => load(() => api.listDeletedCanvases(name || undefined)))
    const [preview] = createResource(choice, selected => load(() => api.previewDeletedCanvas(selected.source)))
    const filtered = createMemo(() => {
        const text = query().trim().toLowerCase()
        return (entries()?.data ?? []).filter(entry => title(entry).toLowerCase().includes(text))
    })

    const choose = (entry: DeletedCanvas) => {
        setFailure('')
        if (backup()) {
            setChoice({ entry, source: { id: entry.id, backup: backup() } })
        } else if (entry.audit_id !== undefined) {
            setChoice({ entry, source: { id: entry.id, audit_id: entry.audit_id } })
        }
    }

    const back = () => {
        if (busy()) return
        setChoice(undefined)
        setFailure('')
        void refetch()
    }

    const restore = async (selected: Choice) => {
        if (busy() || preview.loading || preview()?.data?.id !== selected.entry.id) return
        setBusy(true)
        try {
            const restored = await api.restoreCanvas(selected.source)
            props.onRestored(restored)
        } catch (error) {
            setFailure(error instanceof APIError && error.status === 409
                ? 'This Canvas or one of its items already exists. Nothing was overwritten.'
                : error instanceof APIError ? error.message : 'Could not restore this Canvas. Go back and try again.')
        } finally {
            setBusy(false)
        }
    }

    return (
        <PickerDialog title={choice() ? 'Restore Canvas' : 'Recently deleted'} size="lg" onClose={() => !busy() && props.onClose()}>
            <div class="text-main flex max-h-[72dvh] flex-col gap-3 overflow-y-auto text-sm">
                <Show when={choice()} fallback={
                    <>
                        <label class="flex flex-col gap-1">
                            <span class="text-sub text-xs font-bold">Recovery source</span>
                            <select class={field} aria-label="Recovery source" value={backup()} onChange={event => {
                                setBackup(event.currentTarget.value)
                                setQuery('')
                            }}>
                                <option value="">Recently deleted</option>
                                <Show when={backups()?.data?.length}>
                                    <optgroup label="Server backups">
                                        <For each={backups()?.data}>{item =>
                                            <option value={item.name} selected={backup() === item.name}>{date(item.created_at)} ({item.name})</option>
                                        }</For>
                                    </optgroup>
                                </Show>
                            </select>
                        </label>
                        <Show when={backups()?.error}>
                            <p class="text-sub text-xs">Backups unavailable. {backups()?.error}</p>
                        </Show>
                        <p class="text-sub">{backup()
                            ? 'Only Canvases missing from this library are shown. Select one to preview it.'
                            : 'Select a deleted Canvas to preview it. You can also choose a server backup above.'}</p>
                        <input class={field} type="search" placeholder="Search deleted Canvases" aria-label="Search deleted Canvases"
                            value={query()} onInput={event => setQuery(event.currentTarget.value)} />
                        <Show when={!entries.loading} fallback={<p role="status">Loading Canvases...</p>}>
                            <Show when={!entries()?.error} fallback={
                                <div role="alert">{entries()?.error} <button class="cursor-pointer underline" onClick={() => void refetch()}>Try again</button></div>
                            }>
                                <div class="border-element-accent min-h-12 overflow-y-auto rounded-lg border">
                                    <For each={filtered()} fallback={
                                        <p class="text-sub p-3">{query().trim() ? 'No matching Canvases.' :
                                            backup() ? 'No missing Canvases in this backup.' : 'No recently deleted Canvases.'}</p>
                                    }>
                                        {entry =>
                                            <button type="button" onClick={() => choose(entry)}
                                                class="hover:bg-element-accent border-element-accent flex w-full cursor-pointer items-center gap-2 border-b p-3 text-left last:border-0">
                                                <span class="min-w-0 flex-1">
                                                    <span class="block truncate font-bold">{title(entry)}</span>
                                                    <span class="text-sub block text-xs">{counts(entry)}</span>
                                                    <span class="text-sub block text-xs">{whenSaved(entry)}</span>
                                                </span>
                                                <span aria-hidden="true" class="material-symbols-outlined text-sub">chevron_right</span>
                                            </button>
                                        }
                                    </For>
                                </div>
                            </Show>
                        </Show>
                    </>
                }>{selected =>
                    <>
                        <div>
                            <h4 class="break-words text-base font-bold">{title(selected().entry)}</h4>
                            <p class="text-sub text-xs">{counts(selected().entry)}</p>
                            <p class="text-sub break-all text-xs">{backup() || whenSaved(selected().entry)}</p>
                        </div>
                        <Show when={!preview.loading} fallback={<p role="status">Loading preview...</p>}>
                            <Show when={preview()?.data} fallback={<p role="alert" class="text-danger">{preview()?.error || 'Preview unavailable.'}</p>}>
                                {canvas =>
                                    <Show when={canvas().nodes?.length} fallback={<p>This Canvas is empty.</p>}>
                                        <CanvasThumbnail canvas={canvas()} />
                                    </Show>
                                }
                            </Show>
                        </Show>
                        <p>Restore only this Canvas under its original ID. Existing content stays unchanged. Deleted uploads and linked items stay deleted.</p>
                        <Show when={failure()}><p role="alert" class="text-danger">{failure()}</p></Show>
                        <div class="flex flex-wrap items-center justify-between gap-2">
                            <button type="button" class="text-sub hover:text-main cursor-pointer px-2 py-2 disabled:opacity-50"
                                disabled={busy()} onClick={back}>Back to list</button>
                            <button type="button" class="bg-highlight-strongest rounded-lg px-4 py-2 font-bold text-white enabled:cursor-pointer disabled:opacity-50"
                                disabled={busy() || preview.loading || preview()?.data?.id !== selected().entry.id || !!failure()}
                                onClick={() => void restore(selected())}>{busy() ? 'Restoring...' : 'Restore this Canvas'}</button>
                        </div>
                    </>
                }</Show>
            </div>
        </PickerDialog>
    )
}
