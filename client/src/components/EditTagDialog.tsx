import { createResource, createSignal, Show, type Component } from 'solid-js'
import { Portal } from 'solid-js/web'
import { api, type Tag } from '../api'
import { qk, queryClient } from '../query'
import { PickerDialog } from './Modal'

export const EditTagDialog: Component<{
    tag: Tag
    tags: Tag[]
    onDelete: (tag: Tag) => void
    onClose: () => void
}> = (props) => {
    const [name, setName] = createSignal(props.tag.name)
    const [color, setColor] = createSignal(props.tag.color)
    const [saving, setSaving] = createSignal(false)
    const [error, setError] = createSignal('')
    // The Feed's counts only include the current filter. A rename applies to
    // every Archive, including Moments outside the current page.
    const [count] = createResource(async () => {
        try {
            return (await api.getTagFacets()).counts[props.tag.id] ?? 0
        } catch {
            return null
        }
    })
    const renamed = () => name().trim() !== props.tag.name
    const duplicate = () => renamed() && props.tags.some((tag) =>
        tag.id !== props.tag.id && tag.name.trim().toLowerCase() === name().trim().toLowerCase())
    const canSave = () => !saving() && name().trim() && !duplicate() && (renamed() || color() !== props.tag.color)
    const save = async (event: SubmitEvent) => {
        event.preventDefault()
        if (!canSave()) return
        setSaving(true)
        try {
            await api.updateTag(props.tag.id, renamed() ? name().trim() : undefined, color() !== props.tag.color ? color() : undefined)
            await queryClient.invalidateQueries({ queryKey: qk.tags })
            props.onClose()
        } catch (cause) {
            setError(cause instanceof Error ? cause.message : 'Could not update the Tag.')
            setSaving(false)
        }
    }
    return (
        <Portal>
            <PickerDialog title="Edit Tag" layer="top" onClose={() => !saving() && props.onClose()}>
                <form onSubmit={save} class="text-main flex flex-col gap-4 text-sm">
                    <div class="flex items-end gap-3">
                        <label class="flex min-w-0 flex-1 flex-col gap-1">Name
                            <input class="bg-element border-element-accent h-10 rounded-lg border px-3" required value={name()}
                                onInput={(event) => { setName(event.currentTarget.value); setError('') }} />
                        </label>
                        <label class="flex flex-col gap-1">Colour
                            <input type="color" class="h-10 w-14 cursor-pointer" value={color()} onInput={(event) => setColor(event.currentTarget.value)} />
                        </label>
                    </div>
                    <p class="text-sub" aria-live="polite">
                        {count.loading ? 'Counting Moments...' : count() == null ? 'Changes apply across the library.'
                            : `Changes apply to ${count()} ${count() === 1 ? 'Moment' : 'Moments'} across the library.`}
                    </p>
                    <Show when={duplicate() || error()}>
                        <p role="alert" class="text-danger">{duplicate() ? 'A Tag with that name already exists.' : error()}</p>
                    </Show>
                    <div class="flex items-center justify-end gap-3">
                        <button type="button" disabled={saving()} class="text-danger mr-auto py-2"
                            onClick={() => { props.onClose(); props.onDelete(props.tag) }}>Delete Tag</button>
                        <button type="button" disabled={saving()} onClick={props.onClose}>Cancel</button>
                        <button type="submit" disabled={!canSave()} class="bg-highlight text-plain rounded-lg px-4 py-2 font-bold disabled:opacity-50">
                            {saving() ? 'Saving...' : 'Save'}
                        </button>
                    </div>
                </form>
            </PickerDialog>
        </Portal>
    )
}
