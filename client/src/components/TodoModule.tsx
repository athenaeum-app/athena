import { createSignal, createMemo, createEffect, For, Show, onCleanup, onMount, type Component } from 'solid-js'
import { ConnectionsButton } from './CanvasActions'
import { createStore, produce, reconcile } from 'solid-js/store'
import { api, type Project, type TodoList, type TodoItem, type TodoResetMode } from '../api'
import { dueMs } from '../projectAgenda'
import { AGENDA_SCOPES, formatDue, type AgendaScope } from '../agenda'
import {
    datedRows,
    plannerFromLists,
    plannerFromProjects,
    undatedRows,
    type PlannerRow,
} from '../planner'
import {
    PlannerBody,
    PlannerTray,
    PlannerViewSwitch,
    createPlannerDrag,
    edgeAutoScroll,
    isoAtNoon,
    type PlannerHandlers,
} from './Planner'
import { useUI } from '../ui'
import { Modal, PickerDialog } from './Modal'
import { createListboxNav } from '../listboxNav'
import { prefs, setPref, MODAL_WIDTH_CLASS } from '../prefs'
import { notifyTodoChanged } from '../todoBus'
import { serializeLists, parseLists, type ParsedItem } from '../todoTransfer'
import { copyText } from '../clipboard'
import { PRIORITIES, priorityColor } from '../priority'

// Todo module (ADR-0013): server-synced, library-shared to-do
// lists as a Trello-style board. v2.3 adds per-item due dates, priority,
// recurrence, a linked moment, subtask parentage (schema), plus a board-level
// quick filter / sort and drag-reorder for general-list items.
//
// Two flavours share one data model:
//   - "daily"   lists get a Reset-day action and roll unfinished items over.
//   - "general" (task) lists get a progress bar, notes and drag-reorder.
// Mutations require the ManageTodos permission; when !canManage the whole
// surface is read-only.

interface TodoModuleProps {
    initialListId?: string
    initialTaskId?: string
    onClose: () => void
    canManage: boolean
    onOpenMoment?: (id: string) => void
    // Opens the Projects module on one project, for an agenda row that came
    // from a project card or milestone.
    onOpenProject?: (id: string, tab?: 'board') => void
    // Opens the moment editor in create mode; the supplied callback links the
    // created moment back to the task the picker was opened for.
    onRequestNewMoment?: (link: (momentId: string) => void) => void
}

// ---- shared meta / helpers ----


const RECURRENCES = ['', 'daily', 'weekly', 'monthly']

// How a repeating item decides when it comes back. Only meaningful once a
// recurrence is set, so the picker is hidden until then. Wording is per-period
// rather than "daily/24h" because the same control governs weekly and monthly.
const RESET_MODES: { value: TodoResetMode; label: string; hint: string }[] = [
    { value: 'calendar', label: 'At the start of each period', hint: 'A daily task clears every midnight, whenever you ticked it off.' },
    { value: 'interval', label: 'A full period after completion', hint: 'Finishing early pushes the next one out by the same amount.' },
]

// The same two rules at the level of a whole daily list, which is what clears
// its items now. Worded concretely, since this control sits in the open rather
// than behind a details panel.
const LIST_RESET_MODES: { value: TodoResetMode; label: string }[] = [
    { value: 'calendar', label: 'At the start of the cycle' },
    { value: 'interval', label: 'A full cycle after each tick' },
]
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']

const startOfToday = () => {
    const d = new Date()
    d.setHours(0, 0, 0, 0)
    return d.getTime()
}
const isoToDateInput = (iso?: string) => {
    if (!iso) return ''
    const d = new Date(iso)
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
const dateInputToIso = (s: string) => (s ? new Date(`${s}T00:00:00`).toISOString() : '')
const isOverdue = (i: TodoItem) => !!i.due_at && !i.done && dueMs(i.due_at) < startOfToday()
const isDueToday = (i: TodoItem) => !!i.due_at && dueMs(i.due_at) === startOfToday()

// Resolve + cache linked-moment titles for the little chip on a task.
const momentTitleCache = new Map<string, string>()

export const TodoModule: Component<TodoModuleProps> = (props) => {
    const ui = useUI()
    // Fine-grained store: mutations patch in place so <For> never disposes a
    // column/card (keeps notes, editors, drafts and open detail panels alive).
    const [lists, setLists] = createStore<TodoList[]>([])
    const [loading, setLoading] = createSignal(true)
    const [loadError, setLoadError] = createSignal(false)

    // Board-level quick filter / sort.
    const [search, setSearch] = createSignal('')
    const [doneFilter, setDoneFilter] = createSignal<'all' | 'active' | 'done'>('all')
    const [sortMode, setSortMode] = createSignal<'manual' | 'due' | 'priority'>('manual')
    // Board vs. planner: the planner draws every list and every live project
    // on one run of days, a month, or a plain list, with the undated work in a
    // tray beneath it. Not called an agenda any more, because an agenda is
    // what is due and half of what is here has no date yet.
    const [boardView, setBoardView] = createSignal<'board' | 'planner'>('board')
    // Projects are read for their outstanding work alone, and only the planner
    // shows them, so a failure here leaves the board exactly as it was.
    const [projects, setProjects] = createSignal<Project[]>([])

    // Toggle an item found by its list_id (used by the planner, which is flat).
    const toggleById = (item: TodoItem) => {
        const list = lists.find((l) => l.id === item.list_id)
        if (list) toggleItem(list, item)
    }

    // --- what the planner does to a row ---
    //
    // One surface, two modules behind it, so every handler dispatches on where
    // the row came from. A task is written through the store the board reads;
    // a project row is patched and folded back into the projects the planner
    // was handed, which is a read-only copy here rather than the Projects
    // module's own state.

    const patchProjectRow = (row: PlannerRow, fields: { due_at?: string; done?: boolean }) => {
        const call = row.kind === 'milestone' ? api.updateProjectMilestone(row.id, fields) : api.updateProjectCard(row.id, fields)
        setProjects((all) =>
            all.map((p) =>
                p.id !== row.homeId
                    ? p
                    : {
                          ...p,
                          cards: p.cards.map((c) => (c.id === row.id ? { ...c, ...fields } : c)),
                          milestones: p.milestones.map((m) => (m.id === row.id ? { ...m, ...fields } : m)),
                      },
            ),
        )
        call.catch((err) => {
            console.error('Failed to update project work from the planner:', err)
            ui.toast('Could not change that.', 'error')
        })
    }

    // A date given by dropping a row on a day. Noon rather than midnight, so
    // the day it lands on is the day it was dropped on wherever it is read;
    // null takes the date off, which is what the tray means.
    const scheduleRow = (row: PlannerRow, at: number | null) => {
        const iso = at === null ? '' : isoAtNoon(at)
        if (row.source !== 'task') return patchProjectRow(row, { due_at: iso })
        withItem(row.homeId, row.id, (i) => (i.due_at = iso || undefined))
        api.updateTodoItem(row.id, { due_at: iso }).catch((err) => {
            console.error('Failed to date a task from the planner:', err)
            ui.toast('Could not change that date.', 'error')
            void load()
        })
    }

    // One tick rule: work is finished wherever it is listed. This is where the
    // agenda used to refuse a project row while the Projects overview allowed
    // it, which is what having two of these screens bought.
    const completeRow = (row: PlannerRow) => {
        if (row.source !== 'task') return patchProjectRow(row, { done: true })
        const list = lists.find((l) => l.id === row.homeId)
        const item = list?.items.find((i) => i.id === row.id)
        if (list && item) void toggleItem(list, item)
    }

    // A task's home is a list on the board behind this view; a project row
    // opens its project, which is a module away.
    const openRow = (row: PlannerRow) => {
        if (row.source === 'task') setBoardView('board')
        else props.onOpenProject?.(row.homeId, 'board')
    }

    // Moment picker (link a moment to a task).
    const [momentPicker, setMomentPicker] = createSignal<{ listId: string; itemId: string } | null>(null)

    // Column drag-reorder: id of the column being dragged.
    const [colDrag, setColDrag] = createSignal<string | null>(null)

    // Export / import as text (issue #4).
    const [showTransfer, setShowTransfer] = createSignal(false)
    const [transferText, setTransferText] = createSignal('')
    const [transferError, setTransferError] = createSignal('')
    const [importing, setImporting] = createSignal(false)

    // Import always ADDS lists; it never edits or removes what is already on
    // the board. Reconciling an edited paste against existing rows would mean
    // guessing which task a reworded line used to be, and guessing wrong
    // deletes someone's data. Adding is unambiguous and reversible: delete the
    // old list once the new one looks right.
    const importText = async () => {
        const parsed = parseLists(transferText())
        if (!parsed.length) {
            setTransferError('Nothing to import. Expected lines like "# My list (general)" and "- [ ] A task".')
            return
        }
        setImporting(true)
        setTransferError('')
        try {
            for (const list of parsed) {
                const created = await api.createTodoList(list.kind, list.title || 'Imported list')
                if (list.notes) await api.updateTodoList(created.id, { notes: list.notes })
                for (const item of list.items) {
                    const root = await api.createTodoItem(created.id, item.text)
                    await applyImportedFields(root.id, item)
                    for (const sub of item.subtasks) {
                        const child = await api.createTodoItem(created.id, sub.text, root.id)
                        await applyImportedFields(child.id, sub)
                    }
                }
            }
            await load()
            setShowTransfer(false)
            ui.toast(`Imported ${parsed.length} list${parsed.length === 1 ? '' : 's'}.`, 'success')
        } catch (err) {
            console.error('Failed to import lists:', err)
            setTransferError('Import failed part way through. Some lists may already have been created.')
        } finally {
            setImporting(false)
        }
    }

    // Creation only takes the text, so everything else is a follow-up patch.
    // Done is applied last: marking a recurring item done schedules its next
    // occurrence, which needs the recurrence to already be set.
    const applyImportedFields = async (id: string, item: ParsedItem) => {
        const patch: Parameters<typeof api.updateTodoItem>[1] = {}
        if (item.priority) patch.priority = item.priority
        if (item.dueDate) patch.due_at = new Date(`${item.dueDate}T00:00:00`).toISOString()
        if (item.recurrence) {
            patch.recurrence = item.recurrence
            patch.reset_mode = item.resetMode
        }
        if (Object.keys(patch).length) await api.updateTodoItem(id, patch)
        if (item.done) await api.updateTodoItem(id, { done: true })
    }

    // Every mutation path funnels through withList/withItem (or explicitly
    // notifies below for the few that don't), so any live-embedded card for
    // this list (MomentBody's TodoEmbed) knows to refetch. See todoBus.ts.
    const withList = (id: string, fn: (l: TodoList) => void) => {
        setLists((l) => l.id === id, produce(fn))
        notifyTodoChanged(id)
    }
    const withItem = (listId: string, itemId: string, fn: (i: TodoItem) => void) => {
        setLists((l) => l.id === listId, 'items', (i) => i.id === itemId, produce(fn))
        notifyTodoChanged(listId)
    }

    const load = async () => {
        setLoading(true)
        setLoadError(false)
        try {
            const data = await api.listTodos()
            setLists(reconcile((data ?? []).map((l) => ({ ...l, items: l.items ?? [] }))))
        } catch (err) {
            console.error('Failed to load todos:', err)
            setLoadError(true)
            ui.toast('Could not load to-do lists.', 'error')
        } finally {
            setLoading(false)
        }
    }

    // Projects arrive whole (every card, milestone and document in the
    // library), so they are fetched when the planner is first opened rather
    // than on mount: a board that never shows a deadline should not pay for
    // one. Read access needs no permission of its own, since a project you can
    // open is a project whose deadlines are yours to see.
    let projectsRequested = false
    const showPlanner = async () => {
        setBoardView('planner')
        if (projectsRequested) return
        projectsRequested = true
        try {
            setProjects(await api.listProjects())
        } catch (err) {
            console.error('Failed to load projects for the planner:', err)
            // Left unset so opening the planner again tries once more; the
            // to-do half of it works either way.
            projectsRequested = false
        }
    }

    onMount(load)

    let surface!: HTMLDivElement
    createEffect(() => {
        const taskId = props.initialTaskId
        const listId = props.initialListId
        if ((!taskId && !listId) || loading() || loadError()) return
        setBoardView('board')
        setSearch('')
        setDoneFilter('all')
        const selector = taskId ? `[data-task-id="${CSS.escape(taskId)}"]` : `[data-list-id="${CSS.escape(listId!)}"]`
        const frame = requestAnimationFrame(() => {
            const target = surface.querySelector<HTMLElement>(selector)
            if (!target) {
                ui.toast('This item is no longer available.', 'error')
                return
            }
            target.scrollIntoView({ block: 'center', inline: 'center' })
            target.animate([
                { boxShadow: '0 0 0 3px var(--color-highlight)' },
                { boxShadow: '0 0 0 3px transparent' },
            ], { duration: 2400 })
        })
        onCleanup(() => cancelAnimationFrame(frame))
    })

    // --- list mutations ---

    const newList = async (kind: 'daily' | 'general') => {
        try {
            const created = await api.createTodoList(kind, kind === 'daily' ? 'New routine list' : 'New task list')
            setLists(produce((arr) => arr.push({ ...created, items: created.items ?? [] })))
        } catch (err) {
            console.error('Failed to create list:', err)
            ui.toast('Could not create list.', 'error')
        }
    }

    const renameList = async (list: TodoList, title: string) => {
        const trimmed = title.trim()
        if (!trimmed || trimmed === list.title) return
        try {
            const updated = await api.updateTodoList(list.id, { title: trimmed })
            withList(list.id, (l) => {
                l.title = updated.title
                l.updated_at = updated.updated_at
            })
        } catch (err) {
            console.error('Failed to rename list:', err)
            ui.toast('Could not rename list.', 'error')
        }
    }

    const saveNotes = async (list: TodoList, notes: string) => {
        if (notes === list.notes) return
        try {
            const updated = await api.updateTodoList(list.id, { notes })
            withList(list.id, (l) => {
                l.notes = updated.notes
                l.updated_at = updated.updated_at
            })
        } catch (err) {
            console.error('Failed to save notes:', err)
            ui.toast('Could not save notes.', 'error')
        }
    }

    const removeList = async (list: TodoList) => {
        const ok = await ui.confirm({
            title: 'Delete list?',
            message: `"${list.title}" and all of its items will be permanently removed.`,
            confirmLabel: 'Delete',
            danger: true,
        })
        if (!ok) return
        try {
            await api.deleteTodoList(list.id)
            setLists(produce((arr) => {
                const i = arr.findIndex((l) => l.id === list.id)
                if (i >= 0) arr.splice(i, 1)
            }))
            notifyTodoChanged(list.id)
            ui.toast('List deleted.', 'success')
        } catch (err) {
            console.error('Failed to delete list:', err)
            ui.toast('Could not delete list.', 'error')
        }
    }

    const resetDay = async (list: TodoList) => {
        const ok = await ui.confirm({
            title: 'Start the day again?',
            message: 'Every ticked item is unchecked. Nothing is deleted.',
            confirmLabel: 'Uncheck all',
        })
        if (!ok) return
        try {
            const updated = await api.resetTodoList(list.id)
            withList(list.id, (l) => {
                l.items = updated.items ?? []
                l.notes = updated.notes
                l.updated_at = updated.updated_at
            })
            ui.toast('Day reset.', 'success')
        } catch (err) {
            console.error('Failed to reset list:', err)
            ui.toast('Could not reset the day.', 'error')
        }
    }

    // The broom on a general list. Unlike the reset above this does delete, so
    // it says how many and cannot be a one-tap action.
    const clearCompleted = async (list: TodoList) => {
        const finished = list.items.filter((i) => i.done).length
        if (finished === 0) {
            ui.toast('Nothing completed to clear.', 'info')
            return
        }
        const ok = await ui.confirm({
            title: 'Clear completed?',
            message: `${finished} completed ${finished === 1 ? 'task is' : 'tasks are'} deleted for good. Anything still open stays.`,
            confirmLabel: 'Delete them',
            danger: true,
        })
        if (!ok) return
        try {
            const updated = await api.cleanupTodoList(list.id)
            withList(list.id, (l) => {
                l.items = updated.items ?? []
                l.updated_at = updated.updated_at
            })
            notifyTodoChanged(list.id)
            ui.toast('Completed tasks cleared.', 'success')
        } catch (err) {
            console.error('Failed to clear completed items:', err)
            ui.toast('Could not clear completed tasks.', 'error')
        }
    }

    // Daily lists only: whether ticks clear at midnight or 24h after each tick.
    const setListResetMode = async (list: TodoList, mode: TodoResetMode) => {
        const before = list.reset_mode
        withList(list.id, (l) => (l.reset_mode = mode))
        try {
            await api.updateTodoList(list.id, { reset_mode: mode })
        } catch (err) {
            console.error('Failed to set list reset mode:', err)
            withList(list.id, (l) => (l.reset_mode = before))
            ui.toast('Could not change when the list clears.', 'error')
        }
    }

    const setListWeekday = async (list: TodoList, value: string) => {
        const weekday = value === '' ? null : Number(value)
        const before = list.weekday
        withList(list.id, (l) => {
            if (weekday === null) delete l.weekday
            else l.weekday = weekday
        })
        try {
            const updated = await api.updateTodoList(list.id, { weekday })
            withList(list.id, (l) => Object.assign(l, updated))
            notifyTodoChanged(list.id)
        } catch (err) {
            withList(list.id, (l) => {
                if (before === undefined) delete l.weekday
                else l.weekday = before
            })
            console.error('Failed to update todo weekday:', err)
        }
    }

    // --- item mutations ---

    const addItem = async (list: TodoList, text: string, parentId?: string) => {
        const trimmed = text.trim()
        if (!trimmed) return
        try {
            const item = await api.createTodoItem(list.id, trimmed, parentId)
            setLists((l) => l.id === list.id, 'items', produce((items) => items.push(item)))
            notifyTodoChanged(list.id)
        } catch (err) {
            console.error('Failed to add item:', err)
            ui.toast('Could not add item.', 'error')
        }
    }

    const toggleItem = async (list: TodoList, item: TodoItem) => {
        const prevDone = item.done
        withItem(list.id, item.id, (i) => (i.done = !prevDone))
        try {
            const updated = await api.updateTodoItem(item.id, { done: !prevDone })
            withItem(list.id, item.id, (i) => Object.assign(i, updated))
        } catch (err) {
            console.error('Failed to toggle item:', err)
            withItem(list.id, item.id, (i) => (i.done = prevDone))
            ui.toast('Could not update item.', 'error')
        }
    }

    const editItem = async (list: TodoList, item: TodoItem, text: string) => {
        const trimmed = text.trim()
        if (!trimmed || trimmed === item.text) return
        try {
            const updated = await api.updateTodoItem(item.id, { text: trimmed })
            withItem(list.id, item.id, (i) => Object.assign(i, updated))
        } catch (err) {
            console.error('Failed to edit item:', err)
            ui.toast('Could not update item.', 'error')
        }
    }

    const removeItem = async (list: TodoList, item: TodoItem) => {
        try {
            await api.deleteTodoItem(item.id)
            setLists((l) => l.id === list.id, 'items', produce((items) => {
                const i = items.findIndex((x) => x.id === item.id)
                if (i >= 0) items.splice(i, 1)
            }))
            notifyTodoChanged(list.id)
        } catch (err) {
            console.error('Failed to delete item:', err)
            ui.toast('Could not delete item.', 'error')
        }
    }

    // Generic optimistic field patch for the v2.3 item fields.
    const patchItem = async (list: TodoList, item: TodoItem, optimistic: (i: TodoItem) => void, body: Parameters<typeof api.updateTodoItem>[1]) => {
        const before = { ...item }
        withItem(list.id, item.id, optimistic)
        try {
            const updated = await api.updateTodoItem(item.id, body)
            withItem(list.id, item.id, (i) => Object.assign(i, updated))
        } catch (err) {
            console.error('Failed to update item:', err)
            withItem(list.id, item.id, (i) => Object.assign(i, before))
            ui.toast('Could not update item.', 'error')
        }
    }

    const setPriority = (list: TodoList, item: TodoItem, priority: number) =>
        patchItem(list, item, (i) => (i.priority = priority), { priority })
    const setDue = (list: TodoList, item: TodoItem, dateInput: string) =>
        patchItem(list, item, (i) => (i.due_at = dateInput ? dateInputToIso(dateInput) : undefined), { due_at: dateInput ? dateInputToIso(dateInput) : '' })
    const setRecurrence = (list: TodoList, item: TodoItem, recurrence: string) =>
        patchItem(list, item, (i) => (i.recurrence = recurrence), { recurrence })
    const setResetMode = (list: TodoList, item: TodoItem, mode: TodoResetMode) =>
        patchItem(list, item, (i) => (i.reset_mode = mode), { reset_mode: mode })
    const linkMoment = (list: TodoList, item: TodoItem, momentId: string) =>
        patchItem(list, item, (i) => (i.moment_id = momentId || undefined), { moment_id: momentId })

    const chooseMoment = (id: string) => {
        const p = momentPicker()
        setMomentPicker(null)
        if (!p) return
        const list = lists.find((l) => l.id === p.listId)
        const item = list?.items.find((i) => i.id === p.itemId)
        if (list && item) linkMoment(list, item, id)
    }

    // "Create a new moment to link": hand off to the editor (App), which calls
    // back with the new moment id so we can link it to the task the picker was
    // opened for. The board stays mounted, so the link lands live.
    const createMomentForLink = () => {
        const p = momentPicker()
        setMomentPicker(null)
        if (!p || !props.onRequestNewMoment) return
        const list = lists.find((l) => l.id === p.listId)
        const item = list?.items.find((i) => i.id === p.itemId)
        if (!list || !item) return
        props.onRequestNewMoment((newId) => linkMoment(list, item, newId))
    }

    // Reorder top-level items within a general list, persisting the
    // position PATCH. Subtasks are grouped under their parent, so only
    // parentless items participate in the drag order.
    const reorderItems = (list: TodoList, fromId: string, toId: string) => {
        const items = list.items.filter((i) => !i.parent_id)
        const from = items.findIndex((i) => i.id === fromId)
        const to = items.findIndex((i) => i.id === toId)
        if (from < 0 || to < 0 || from === to) return
        const reordered = [...items]
        const [moved] = reordered.splice(from, 1)
        reordered.splice(to, 0, moved)
        // Optimistic: rewrite positions in place (withItem notifies per-call).
        reordered.forEach((it, idx) => withItem(list.id, it.id, (i) => (i.position = idx)))
        // Persist (best-effort; positions are last-write-wins anyway).
        reordered.forEach((it, idx) => {
            void api.updateTodoItem(it.id, { position: idx }).catch(() => {})
        })
    }

    // Reorder whole list columns. Moves the dragged
    // column before the drop-target column and persists each new position.
    const reorderLists = (fromId: string, toId: string) => {
        const order = lists.map((l) => l.id)
        const from = order.indexOf(fromId)
        const to = order.indexOf(toId)
        if (from < 0 || to < 0 || from === to) return
        const [moved] = order.splice(from, 1)
        order.splice(to, 0, moved)
        // Optimistic: reorder the store array in place (objects keep identity,
        // so <For> reorders the DOM without disposing a column) and renumber.
        setLists(produce((arr) => {
            arr.sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id))
            arr.forEach((l, idx) => (l.position = idx))
        }))
        order.forEach((id, idx) => {
            void api.updateTodoList(id, { position: idx }).catch(() => {})
        })
    }

    return (
        <Modal onClose={props.onClose} class="animate-fade-in">
            <div ref={surface} class={`bg-element-matte border-element-accent flex h-[85vh] w-[92vw] flex-col rounded-lg border shadow-2xl overflow-hidden ${MODAL_WIDTH_CLASS[prefs().todoWidth]}`}>
                {/* Header */}
                <div class="bg-element border-element-accent flex flex-wrap items-center justify-between gap-3 border-b px-5 py-3">
                    <div class="flex items-center gap-2">
                        <span class="material-symbols-outlined text-highlight text-xl">checklist</span>
                        <h2 class="text-main font-serif text-2xl font-semibold">To-Do Board</h2>
                    </div>

                    {/* Quick filter / sort + board/agenda toggle */}
                    <div class="flex flex-1 flex-wrap items-center justify-end gap-2">
                        <div class="border-element-accent flex overflow-hidden rounded-md border">
                            <button
                                onClick={() => setBoardView('board')}
                                class="flex items-center gap-1 px-2.5 py-1.5 text-xs transition-colors"
                                classList={{ 'bg-highlight-strongest text-white': boardView() === 'board', 'text-sub hover:text-main': boardView() !== 'board' }}
                                title="Board view"
                            >
                                <span class="material-symbols-outlined text-sm">view_kanban</span>
                                Board
                            </button>
                            <button
                                onClick={() => void showPlanner()}
                                class="flex items-center gap-1 px-2.5 py-1.5 text-xs transition-colors"
                                classList={{ 'bg-highlight-strongest text-white': boardView() === 'planner', 'text-sub hover:text-main': boardView() !== 'planner' }}
                                title="Planner view"
                            >
                                <span class="material-symbols-outlined text-sm">calendar_month</span>
                                Planner
                            </button>
                        </div>
                        <div class="relative">
                            <span class="material-symbols-outlined text-sub pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-base">search</span>
                            <input
                                type="text"
                                value={search()}
                                onInput={(e) => setSearch(e.currentTarget.value)}
                                placeholder="Filter items..."
                                class="bg-element-matte text-main border-element-accent focus:border-highlight w-40 rounded-md border py-1.5 pl-8 pr-2 text-sm focus:outline-none"
                            />
                        </div>
                        <Show when={boardView() === 'board'}>
                            <button
                                onClick={() => setPref('showSubtaskAdders', !prefs().showSubtaskAdders)}
                                title={prefs().showSubtaskAdders ? 'Hide the per-task subtask inputs' : 'Show a subtask input under each task'}
                                class="border-element-accent flex items-center rounded-md border px-2 py-1.5 text-xs transition-colors"
                                classList={{ 'bg-highlight-strongest text-white': prefs().showSubtaskAdders, 'bg-element-matte text-sub hover:text-main': !prefs().showSubtaskAdders }}
                            >
                                <span class="material-symbols-outlined text-sm">subdirectory_arrow_right</span>
                            </button>
                            <select
                                value={doneFilter()}
                                onChange={(e) => setDoneFilter(e.currentTarget.value as any)}
                                class="bg-element-matte text-sub border-element-accent rounded-md border px-2 py-1.5 text-xs focus:outline-none"
                                title="Show"
                            >
                                <option value="all">All</option>
                                <option value="active">Active</option>
                                <option value="done">Done</option>
                            </select>
                            <select
                                value={sortMode()}
                                onChange={(e) => setSortMode(e.currentTarget.value as any)}
                                class="bg-element-matte text-sub border-element-accent rounded-md border px-2 py-1.5 text-xs focus:outline-none"
                                title="Sort"
                            >
                                <option value="manual">Manual order</option>
                                <option value="due">By due date</option>
                                <option value="priority">By priority</option>
                            </select>
                        </Show>
                        <button
                            onClick={() => {
                                setTransferText(serializeLists(lists))
                                setTransferError('')
                                setShowTransfer(true)
                            }}
                            class="text-sub hover:text-main transition-colors hover:cursor-pointer"
                            title="Export or import lists as text"
                        >
                            <span class="material-symbols-outlined">import_export</span>
                        </button>
                        <button onClick={props.onClose} class="text-sub hover:text-main transition-colors" title="Close">
                            <span class="material-symbols-outlined">close</span>
                        </button>
                    </div>
                </div>

                {/* Body */}
                <div class="flex-1 min-h-0 overflow-hidden">
                    <Show
                        when={!loading()}
                        fallback={
                            <div class="flex h-full items-center justify-center">
                                <p class="text-sub text-sm">Loading...</p>
                            </div>
                        }
                    >
                        <Show
                            when={!loadError()}
                            fallback={
                                <div class="flex h-full flex-col items-center justify-center gap-3 text-center">
                                    <span class="material-symbols-outlined text-danger text-3xl">error</span>
                                    <p class="text-sub text-sm">Could not load your to-do lists.</p>
                                    <button
                                        onClick={load}
                                        class="border-element-accent text-sub hover:text-main flex items-center gap-1 rounded-md border px-3 py-1.5 text-xs transition-colors hover:cursor-pointer"
                                    >
                                        <span class="material-symbols-outlined text-sm">refresh</span>
                                        Retry
                                    </button>
                                </div>
                            }
                        >
                            <Show
                                when={boardView() === 'board'}
                                fallback={
                                    <TasksPlanner
                                        lists={lists}
                                        projects={projects()}
                                        search={search()}
                                        canManage={props.canManage}
                                        onSchedule={scheduleRow}
                                        onComplete={completeRow}
                                        onOpen={openRow}
                                        onOpenMoment={props.onOpenMoment}
                                    />
                                }
                            >
                            <div class="flex h-full items-start gap-4 overflow-x-auto p-5">
                                <For each={lists}>
                                    {(list, index) => (
                                        <div
                                            class="flex max-h-full shrink-0 transition-opacity"
                                            classList={{ 'opacity-40': colDrag() === list.id }}
                                            onDragOver={(e) => {
                                                if (colDrag() && colDrag() !== list.id) e.preventDefault()
                                            }}
                                            onDrop={(e) => {
                                                const from = colDrag()
                                                if (from && from !== list.id) {
                                                    e.preventDefault()
                                                    reorderLists(from, list.id)
                                                }
                                                setColDrag(null)
                                            }}
                                        >
                                            <ListColumn
                                                list={list}
                                                canManage={props.canManage}
                                                search={search()}
                                                doneFilter={doneFilter()}
                                                sortMode={sortMode()}
                                                canReorderColumns={props.canManage && sortMode() === 'manual'}
                                                onColumnGrab={() => setColDrag(list.id)}
                                                onColumnDrop={() => setColDrag(null)}
                                                onMoveLeft={
                                                    props.canManage && sortMode() === 'manual' && index() > 0
                                                        ? () => reorderLists(list.id, lists[index() - 1].id)
                                                        : undefined
                                                }
                                                onMoveRight={
                                                    props.canManage && sortMode() === 'manual' && index() < lists.length - 1
                                                        ? () => reorderLists(list.id, lists[index() + 1].id)
                                                        : undefined
                                                }
                                                onRename={(t) => renameList(list, t)}
                                                onDelete={() => removeList(list)}
                                                onSaveNotes={(n) => saveNotes(list, n)}
                                                onReset={() => resetDay(list)}
                                                onCleanup={() => clearCompleted(list)}
                                                onSetListResetMode={(m) => setListResetMode(list, m)}
                                                onSetListWeekday={(day) => setListWeekday(list, day)}
                                                onAddItem={(t) => addItem(list, t)}
                                                onAddSubtask={(parentId, t) => addItem(list, t, parentId)}
                                                onToggle={(it) => toggleItem(list, it)}
                                                onEditItem={(it, t) => editItem(list, it, t)}
                                                onRemoveItem={(it) => removeItem(list, it)}
                                                onSetPriority={(it, p) => setPriority(list, it, p)}
                                                onSetDue={(it, d) => setDue(list, it, d)}
                                                onSetRecurrence={(it, r) => setRecurrence(list, it, r)}
                                                onSetResetMode={(it, m) => setResetMode(list, it, m)}
                                                onLinkMoment={(it) => setMomentPicker({ listId: list.id, itemId: it.id })}
                                                onUnlinkMoment={(it) => linkMoment(list, it, '')}
                                                onOpenMoment={props.onOpenMoment}
                                                onReorder={(fromId, toId) => reorderItems(list, fromId, toId)}
                                            />
                                        </div>
                                    )}
                                </For>

                                <Show
                                    when={props.canManage}
                                    fallback={
                                        <Show when={lists.length === 0}>
                                            <p class="text-sub/60 mt-4 text-sm italic">No to-do lists yet.</p>
                                        </Show>
                                    }
                                >
                                    <div class="bg-element/40 border-element-accent flex w-72 shrink-0 flex-col gap-2 rounded-lg border border-dashed p-3">
                                        <p class="text-sub font-serif text-sm">Add a list</p>
                                        <button
                                            onClick={() => newList('general')}
                                            class="bg-highlight-strongest flex items-center justify-center gap-1 rounded-md px-3 py-1.5 text-xs text-white transition-[filter] hover:brightness-110 hover:cursor-pointer"
                                        >
                                            <span class="material-symbols-outlined text-sm">add</span>
                                            New task list
                                        </button>
                                        <button
                                            onClick={() => newList('daily')}
                                            class="border-element-accent text-sub hover:text-main flex items-center justify-center gap-1 rounded-md border px-3 py-1.5 text-xs transition-colors hover:cursor-pointer"
                                        >
                                            <span class="material-symbols-outlined text-sm">add</span>
                                            New routine list
                                        </button>
                                    </div>
                                </Show>
                            </div>
                            </Show>
                        </Show>
                    </Show>
                </div>
            </div>

            <Show when={momentPicker()}>
                <MomentPickerLite
                    onPick={chooseMoment}
                    onCreate={props.onRequestNewMoment ? createMomentForLink : undefined}
                    onClose={() => setMomentPicker(null)}
                />
            </Show>

            <Show when={showTransfer()}>
                <Modal
                    onClose={() => setShowTransfer(false)}
                    layer="top"
                    scrim="heavy"
                    class="animate-fade-in p-4 backdrop-blur-sm"
                >
                    <div class="bg-element-matte border-element-accent flex max-h-[85vh] w-full max-w-2xl flex-col gap-3 rounded-2xl border p-5">
                        <div class="flex items-center justify-between">
                            <h3 class="text-main font-serif text-lg">Export / import</h3>
                            <button onClick={() => setShowTransfer(false)} class="text-sub hover:text-main hover:cursor-pointer" title="Close">
                                <span class="material-symbols-outlined">close</span>
                            </button>
                        </div>
                        <p class="text-sub text-xs leading-relaxed">
                            The whole board as plain text. Copy it out, edit it anywhere, paste it back. Importing
                            <strong class="text-main"> adds new lists</strong> and never changes or deletes the ones already here, so
                            delete the originals yourself once the result looks right.
                        </p>
                        <textarea
                            value={transferText()}
                            onInput={(e) => setTransferText(e.currentTarget.value)}
                            spellcheck={false}
                            class="bg-element text-main border-element-accent focus:border-highlight min-h-[18rem] flex-1 resize-y rounded-lg border p-3 font-mono text-xs focus:outline-none"
                        />
                        <Show when={transferError()}>
                            <p class="text-danger text-xs">{transferError()}</p>
                        </Show>
                        <div class="flex items-center justify-end gap-2">
                            <button
                                onClick={() => {
                                    void copyText(transferText()).then((done) =>
                                        done
                                            ? ui.toast('Copied to the clipboard.', 'success')
                                            : ui.toast('Could not reach the clipboard from this page.', 'error'),
                                    )
                                }}
                                class="border-element-accent text-sub hover:text-main rounded-lg border px-3 py-2 text-xs font-bold transition-colors hover:cursor-pointer"
                            >
                                Copy
                            </button>
                            <Show when={props.canManage}>
                                <button
                                    onClick={() => void importText()}
                                    disabled={importing()}
                                    class="bg-highlight-strongest rounded-lg px-3 py-2 text-xs font-bold text-white transition-[filter] hover:brightness-110 disabled:opacity-50 hover:cursor-pointer"
                                >
                                    {importing() ? 'Importing...' : 'Import as new lists'}
                                </button>
                            </Show>
                        </div>
                    </div>
                </Modal>
            </Show>
        </Modal>
    )
}

// --- the planner ---
// The Tasks module's second view, and the same surface the Projects overview
// draws: a fortnight of days, a month to drag onto, a plain list, and the tray
// of everything with no date yet.
//
// It carries a scope, because a chore and a milestone are the same question to
// whoever is looking at a Tuesday. Everything is the default: the reason to
// open this is to see the week, not one module's share of it.
const SCOPE_LABELS: Record<AgendaScope, string> = {
    all: 'Everything',
    tasks: 'Tasks',
    projects: 'Projects',
}

const TasksPlanner: Component<{
    lists: TodoList[]
    projects: Project[]
    search: string
    canManage: boolean
    onSchedule: (row: PlannerRow, at: number | null) => void
    onComplete: (row: PlannerRow) => void
    onOpen: (row: PlannerRow) => void
    onOpenMoment?: (id: string) => void
}> = (props) => {
    const scope = () => prefs().tasksPlannerScope
    const view = () => prefs().tasksPlannerView
    const rows = createMemo(() => {
        const needle = props.search.trim().toLowerCase()
        const all = [
            ...(scope() === 'projects' ? [] : plannerFromLists(props.lists)),
            ...(scope() === 'tasks' ? [] : plannerFromProjects(props.projects)),
        ]
        // The board's search box narrows the planner too, against the words a
        // row actually shows.
        return needle
            ? all.filter((row) => `${row.title} ${row.homeTitle} ${row.groupTitle ?? ''}`.toLowerCase().includes(needle))
            : all
    })
    const drag = createPlannerDrag({ enabled: () => props.canManage, schedule: props.onSchedule })
    const handlers = (): PlannerHandlers => ({
        drag,
        onOpen: props.onOpen,
        onComplete: props.canManage ? props.onComplete : undefined,
        onOpenMoment: props.onOpenMoment,
        openTitle: (row) => (row.source === 'task' ? 'Open the list it is on' : `Open ${row.homeTitle} on the board`),
    })
    // The screen is the scroller, so a drag held near its top or bottom walks
    // the run of days rather than stopping at the fold.
    const pageScroll = edgeAutoScroll('y')

    return (
        <div
            data-testid="tasks-planner"
            ref={pageScroll.ref}
            onDragOver={pageScroll.onDragOver}
            onDragLeave={pageScroll.stop}
            onDrop={pageScroll.stop}
            onDragEnd={pageScroll.stop}
            class="h-full overflow-y-auto p-5"
        >
            <div class="mb-4 flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
                {/* Which half of what is due, in the same three scopes an
                    agenda embed offers (ADR-0021). */}
                <div data-testid="planner-scope" class="border-element-accent flex shrink-0 overflow-hidden rounded-md border">
                    <For each={AGENDA_SCOPES}>
                        {(option) => (
                            <button
                                onClick={() => setPref('tasksPlannerScope', option)}
                                class="px-2.5 py-1 text-xs transition-colors hover:cursor-pointer"
                                classList={{
                                    'bg-highlight-strongest text-white': scope() === option,
                                    'text-sub hover:text-main': scope() !== option,
                                }}
                                title={`Show ${SCOPE_LABELS[option].toLowerCase()}`}
                            >
                                {SCOPE_LABELS[option]}
                            </button>
                        )}
                    </For>
                </div>
                <ConnectionsButton kind="agenda" id={scope()} title={`Agenda (${scope()})`} />
                <PlannerViewSwitch
                    view={view()}
                    setView={(v) => setPref('tasksPlannerView', v)}
                    vertical={prefs().tasksPlannerVertical}
                    setVertical={(v) => setPref('tasksPlannerVertical', v)}
                />
            </div>

            <PlannerBody
                rows={datedRows(rows())}
                view={view()}
                vertical={prefs().tasksPlannerVertical}
                handlers={handlers()}
                emptyNote="Nothing dated. Give a task or a project card a due date to see it here."
            />

            {/* The tray is the point of the whole thing here: a chore that
                belongs to no project has never had anywhere to be planned. It
                goes with the surfaces you can drop onto, not with the list,
                where a bucket is a range of days and a drop would have to
                guess which. */}
            <Show when={view() !== 'list'}>
                <PlannerTray
                    rows={undatedRows(rows(), prefs().tasksPlannerSort)}
                    sort={prefs().tasksPlannerSort}
                    setSort={(sort) => setPref('tasksPlannerSort', sort)}
                    homeWord={scope() === 'projects' ? 'Project' : scope() === 'tasks' ? 'List' : 'Where'}
                    handlers={handlers()}
                />
            </Show>
        </div>
    )
}
// --- single list column ---

interface ListColumnProps {
    list: TodoList
    canManage: boolean
    search: string
    doneFilter: 'all' | 'active' | 'done'
    sortMode: 'manual' | 'due' | 'priority'
    canReorderColumns: boolean
    onColumnGrab: () => void
    onColumnDrop: () => void
    // Absent at the respective end of the board.
    onMoveLeft?: () => void
    onMoveRight?: () => void
    onRename: (title: string) => void
    onDelete: () => void
    onSaveNotes: (notes: string) => void
    onReset?: () => void
    onCleanup: () => void
    onSetListResetMode: (mode: TodoResetMode) => void
    onSetListWeekday: (weekday: string) => void
    onAddItem: (text: string) => void
    onAddSubtask: (parentId: string, text: string) => void
    onToggle: (item: TodoItem) => void
    onEditItem: (item: TodoItem, text: string) => void
    onRemoveItem: (item: TodoItem) => void
    onSetPriority: (item: TodoItem, priority: number) => void
    onSetDue: (item: TodoItem, dateInput: string) => void
    onSetRecurrence: (item: TodoItem, recurrence: string) => void
    onSetResetMode: (item: TodoItem, mode: TodoResetMode) => void
    onLinkMoment: (item: TodoItem) => void
    onUnlinkMoment: (item: TodoItem) => void
    onOpenMoment?: (id: string) => void
    onReorder: (fromId: string, toId: string) => void
}

const ListColumn: Component<ListColumnProps> = (props) => {
    const [draft, setDraft] = createSignal('')
    const [showNotes, setShowNotes] = createSignal(false)
    const [dragId, setDragId] = createSignal<string | null>(null)

    const isDaily = () => props.list.kind === 'daily'
    const total = () => props.list.items.length
    const done = () => props.list.items.filter((i) => i.done).length
    const percent = () => (total() === 0 ? 0 : Math.round((done() / total()) * 100))
    const canDrag = () => props.canManage && props.sortMode === 'manual' && !isDaily()

    // Apply the board filter, then sort per the board sort mode.
    const visible = (items: TodoItem[]) => {
        const q = props.search.trim().toLowerCase()
        let out = items.filter((i) => {
            if (q && !i.text.toLowerCase().includes(q)) return false
            if (props.doneFilter === 'active' && i.done) return false
            if (props.doneFilter === 'done' && !i.done) return false
            return true
        })
        if (props.sortMode === 'due') {
            out = [...out].sort((a, b) => dueMs(a.due_at) - dueMs(b.due_at))
        } else if (props.sortMode === 'priority') {
            out = [...out].sort((a, b) => b.priority - a.priority)
        } else {
            // Manual order is the `position` field, which is what a reorder
            // rewrites and what the server sorts by on load. Without this the
            // renumbering was invisible until a reload, so a drag appeared to
            // snap back. Stable, so equal positions keep their load order,
            // matching the server's position ASC, created_at ASC.
            out = [...out].sort((a, b) => a.position - b.position)
        }
        return out
    }

    // Top-level (parentless) items drive the column; subtasks nest under them.
    const current = () => visible(props.list.items.filter((i) => !i.parent_id))
    const childrenOf = (parentId: string) => visible(props.list.items.filter((i) => i.parent_id === parentId))
    // True subtask progress (unaffected by the board filter/sort).
    const subProgress = (parentId: string) => {
        const kids = props.list.items.filter((i) => i.parent_id === parentId)
        return { done: kids.filter((k) => k.done).length, total: kids.length }
    }

    const submitDraft = () => {
        const text = draft().trim()
        if (!text) return
        props.onAddItem(text)
        setDraft('')
    }

    return (
        <div data-list-id={props.list.id} data-testid="todo-column" class="bg-element border-element-accent flex max-h-full w-72 shrink-0 flex-col rounded-lg border">
            {/* Column header */}
            <div class="border-element-accent flex flex-col gap-2 border-b p-3">
                <div class="flex items-center gap-2">
                    <Show when={props.canReorderColumns}>
                        {/* The variant sits on this wrapper, not on the icon:
                            the Material Symbols stylesheet is imported unlayered
                            and sets display on .material-symbols-outlined, which
                            outranks any layered Tailwind display utility. */}
                        <span class="no-hover:hidden flex shrink-0">
                            <span
                                draggable={true}
                                onDragStart={(e) => {
                                    e.dataTransfer?.setData('text/plain', props.list.id)
                                    props.onColumnGrab()
                                }}
                                onDragEnd={() => props.onColumnDrop()}
                                title="Drag to reorder list"
                                class="material-symbols-outlined text-sub/40 hover:text-sub cursor-grab text-base"
                            >
                                drag_indicator
                            </span>
                        </span>
                        {/* The grip above is HTML5 drag-and-drop, which never
                            fires on touch, so without a pointer it is swapped
                            for a pair of nudges rather than left there as dead
                            weight you cannot use. */}
                        <div class="has-hover:hidden flex shrink-0 items-center">
                            <button
                                onClick={() => props.onMoveLeft?.()}
                                disabled={!props.onMoveLeft}
                                title="Move list left"
                                aria-label={`Move list ${props.list.title} left`}
                                class="text-sub/60 hover:text-sub flex items-center disabled:opacity-30"
                            >
                                <span class="material-symbols-outlined text-base">chevron_left</span>
                            </button>
                            <button
                                onClick={() => props.onMoveRight?.()}
                                disabled={!props.onMoveRight}
                                title="Move list right"
                                aria-label={`Move list ${props.list.title} right`}
                                class="text-sub/60 hover:text-sub flex items-center disabled:opacity-30"
                            >
                                <span class="material-symbols-outlined text-base">chevron_right</span>
                            </button>
                        </div>
                    </Show>
                    <ConnectionsButton kind="todo" id={props.list.id} title={props.list.title} />
                    <Show
                        when={props.canManage}
                        fallback={<span class="text-main font-serif flex-1 truncate text-sm font-semibold">{props.list.title}</span>}
                    >
                        <input
                            type="text"
                            value={props.list.title}
                            onChange={(e) => props.onRename(e.currentTarget.value)}
                            // min-w-0, or the row cannot shrink it: an input's
                            // automatic minimum is its size attribute, about 20
                            // characters, which is wider than the space left in
                            // a w-72 column once the grip and buttons are in.
                            // The row then overflows and the trailing buttons
                            // are drawn over the next column.
                            class="bg-element-matte text-main font-serif border-element-accent focus:border-highlight min-w-0 flex-1 rounded-md border px-2 py-1 text-sm font-semibold focus:outline-none"
                        />
                        <Show when={isDaily() && props.onReset}>
                            <button
                                onClick={() => props.onReset?.()}
                                title="Uncheck everything now"
                                class="text-sub hover:text-main flex shrink-0 items-center hover:cursor-pointer"
                            >
                                <span class="material-symbols-outlined text-base">restart_alt</span>
                            </button>
                        </Show>
                        {/* Deleting finished work belongs to a task list: a daily
                            list's entries are the routine itself, and it clears
                            its own ticks without anything being thrown away. */}
                        <Show when={!isDaily()}>
                            <button onClick={props.onCleanup} title="Clear completed tasks" class="text-sub hover:text-main flex shrink-0 items-center hover:cursor-pointer">
                                <span class="material-symbols-outlined text-base">cleaning_services</span>
                            </button>
                        </Show>
                        <button onClick={props.onDelete} title="Delete list" class="text-sub hover:text-danger flex shrink-0 items-center hover:cursor-pointer">
                            <span class="material-symbols-outlined text-base">delete</span>
                        </button>
                    </Show>
                </div>

                <div class="flex items-center gap-2">
                    <Show when={isDaily()}>
                        <span class="text-highlight border-element-accent rounded-full border px-2 py-0.5 text-[10px] font-medium uppercase tracking-wide">{props.list.weekday === undefined ? 'Routine' : 'Weekly'}</span>
                    </Show>
                    <span class="text-sub whitespace-nowrap text-xs">
                        {done()}/{total()} done
                    </span>
                    <Show when={!isDaily() && total() > 0}>
                        <div class="bg-element-accent ml-auto h-1.5 w-16 overflow-hidden rounded-full">
                            <div class="bg-highlight-strongest h-full rounded-full transition-all" style={{ width: `${percent()}%` }} />
                        </div>
                        <span class="text-sub font-mono text-[10px]">{percent()}%</span>
                    </Show>
                </div>

                {/* A daily list clears itself, so it has to say when. The button
                    above is only for clearing it early. On its own row: beside
                    the counter it squeezed "0/1 done" onto two lines, and the
                    longer of the two labels would not have fitted a 288px
                    column at all. */}
                <Show when={isDaily() && props.canManage}>
                    <select
                        value={props.list.weekday === undefined ? '' : String(props.list.weekday)}
                        onChange={(e) => props.onSetListWeekday(e.currentTarget.value)}
                        title="Which day this list appears"
                        class="bg-element-matte text-sub border-element-accent focus:border-highlight w-full rounded border px-1.5 py-1 text-[11px] focus:outline-none hover:cursor-pointer"
                    >
                        <option value="">Every day</option>
                        <For each={WEEKDAYS}>{(day, index) => <option value={index()}>{day}</option>}</For>
                    </select>
                    <select
                        value={props.list.reset_mode}
                        onChange={(e) => props.onSetListResetMode(e.currentTarget.value as TodoResetMode)}
                        title="When ticks clear on their own"
                        class="bg-element-matte text-sub border-element-accent focus:border-highlight w-full rounded border px-1.5 py-1 text-[11px] focus:outline-none hover:cursor-pointer"
                    >
                        <For each={LIST_RESET_MODES}>{(m) => <option value={m.value}>{m.label}</option>}</For>
                    </select>
                </Show>
            </div>

            {/* Scrollable item stack */}
            <div class="min-h-0 flex-1 space-y-2 overflow-y-auto p-3">
                <Show when={current().length > 0} fallback={<p class="text-sub/50 py-2 text-center text-xs italic">No items.</p>}>
                    <For each={current()}>
                        {(item, index) => (
                            <div>
                                <div
                                    draggable={canDrag()}
                                    onDragStart={(e) => {
                                        if (!canDrag()) return
                                        setDragId(item.id)
                                        e.dataTransfer?.setData('text/plain', item.id)
                                    }}
                                    onDragOver={(e) => {
                                        if (canDrag() && dragId() && dragId() !== item.id) e.preventDefault()
                                    }}
                                    onDrop={(e) => {
                                        if (!canDrag()) return
                                        e.preventDefault()
                                        const from = dragId()
                                        if (from && from !== item.id) props.onReorder(from, item.id)
                                        setDragId(null)
                                    }}
                                    onDragEnd={() => setDragId(null)}
                                    classList={{ 'opacity-40': dragId() === item.id }}
                                >
                                    <ItemCard
                                        item={item}
                                        canManage={props.canManage}
                                        canDrag={canDrag()}
                                        daily={isDaily()}
                                        subCount={subProgress(item.id)}
                                        onToggle={() => props.onToggle(item)}
                                        onEdit={(t) => props.onEditItem(item, t)}
                                        onRemove={() => props.onRemoveItem(item)}
                                        onSetPriority={(p) => props.onSetPriority(item, p)}
                                        onSetDue={(d) => props.onSetDue(item, d)}
                                        onSetRecurrence={(r) => props.onSetRecurrence(item, r)}
                                        onSetResetMode={(m) => props.onSetResetMode(item, m)}
                                        onLinkMoment={() => props.onLinkMoment(item)}
                                        onUnlinkMoment={() => props.onUnlinkMoment(item)}
                                        onOpenMoment={props.onOpenMoment}
                                        // Ids, not indices, so this lands on the same
                                        // path as a drop onto the neighbouring card.
                                        onMoveUp={
                                            canDrag() && index() > 0
                                                ? () => props.onReorder(item.id, current()[index() - 1].id)
                                                : undefined
                                        }
                                        onMoveDown={
                                            canDrag() && index() < current().length - 1
                                                ? () => props.onReorder(item.id, current()[index() + 1].id)
                                                : undefined
                                        }
                                    />
                                </div>

                                {/* Subtasks: nested one level under the parent. The
                                    per-task adder is hidden unless toggled on (prefs). */}
                                <Show when={childrenOf(item.id).length > 0 || (props.canManage && !isDaily() && prefs().showSubtaskAdders)}>
                                    <div class="border-element-accent ml-4 mt-1.5 space-y-1.5 border-l pl-2.5">
                                        <For each={childrenOf(item.id)}>
                                            {(sub) => (
                                                <ItemCard
                                                    item={sub}
                                                    canManage={props.canManage}
                                                    canDrag={false}
                                                    daily={isDaily()}
                                                    subtask
                                                    onToggle={() => props.onToggle(sub)}
                                                    onEdit={(t) => props.onEditItem(sub, t)}
                                                    onRemove={() => props.onRemoveItem(sub)}
                                                    onSetPriority={(p) => props.onSetPriority(sub, p)}
                                                    onSetDue={(d) => props.onSetDue(sub, d)}
                                                    onSetRecurrence={(r) => props.onSetRecurrence(sub, r)}
                                                    onSetResetMode={(m) => props.onSetResetMode(sub, m)}
                                                    onLinkMoment={() => props.onLinkMoment(sub)}
                                                    onUnlinkMoment={() => props.onUnlinkMoment(sub)}
                                                    onOpenMoment={props.onOpenMoment}
                                                />
                                            )}
                                        </For>
                                        <Show when={props.canManage && !isDaily() && prefs().showSubtaskAdders}>
                                            <SubtaskAdder onAdd={(t) => props.onAddSubtask(item.id, t)} />
                                        </Show>
                                    </div>
                                </Show>
                            </div>
                        )}
                    </For>
                </Show>

                {/* Notes (task lists only) */}
                <Show when={!isDaily()}>
                    <div class="pt-1">
                        <button onClick={() => setShowNotes((v) => !v)} class="text-sub hover:text-main flex items-center gap-1 text-[11px] hover:cursor-pointer">
                            <span class="material-symbols-outlined text-sm">{showNotes() ? 'expand_less' : 'expand_more'}</span>
                            Notes
                        </button>
                        <Show when={showNotes()}>
                            <textarea
                                value={props.list.notes}
                                disabled={!props.canManage}
                                onBlur={(e) => props.canManage && props.onSaveNotes(e.currentTarget.value)}
                                placeholder="Notes..."
                                rows={3}
                                class="bg-element-matte text-sub border-element-accent focus:border-highlight mt-1 w-full resize-y rounded-md border px-2 py-1.5 text-xs focus:outline-none disabled:opacity-70"
                            />
                        </Show>
                    </div>
                </Show>
            </div>

            {/* Add item */}
            <Show when={props.canManage}>
                {/* A form, not a bare input: a touch keyboard's go key submits
                    the enclosing form, and with no form to submit it did
                    nothing here. preventDefault stops the browser navigating
                    to the form action, which is what made Enter look like it
                    was leaving the board. enterkeyhint labels the key. */}
                <form
                    class="border-element-accent border-t p-3"
                    onSubmit={(e) => {
                        e.preventDefault()
                        submitDraft()
                    }}
                >
                    <input
                        type="text"
                        value={draft()}
                        enterkeyhint="done"
                        onInput={(e) => setDraft(e.currentTarget.value)}
                        onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                                e.preventDefault()
                                submitDraft()
                            }
                        }}
                        placeholder="Add an item..."
                        class="bg-element-matte text-main border-element-accent focus:border-highlight w-full rounded-md border px-2 py-1.5 text-sm focus:outline-none"
                    />
                </form>
            </Show>
        </div>
    )
}

// --- single item card ---

interface ItemCardProps {
    item: TodoItem
    canManage: boolean
    // On a daily list. Due dates and Repeat are hidden there: everything on
    // such a list is today's business, and the list clears its own ticks, so
    // both controls only ever said the same thing twice.
    daily?: boolean
    canDrag: boolean
    // subtask renders the card more compactly (nested under a parent);
    // subCount shows a done/total badge for a parent that has children.
    subtask?: boolean
    subCount?: { done: number; total: number }
    onToggle: () => void
    onEdit: (text: string) => void
    onRemove: () => void
    onSetPriority: (priority: number) => void
    onSetDue: (dateInput: string) => void
    onSetRecurrence: (recurrence: string) => void
    onSetResetMode: (mode: TodoResetMode) => void
    onLinkMoment: () => void
    onUnlinkMoment: () => void
    onOpenMoment?: (id: string) => void
    // Absent when this item cannot move that way (top/bottom of the column, or
    // the column is not manually ordered at all).
    onMoveUp?: () => void
    onMoveDown?: () => void
}

const ItemCard: Component<ItemCardProps> = (props) => {
    const [editing, setEditing] = createSignal(false)
    const [draft, setDraft] = createSignal('')
    const [detail, setDetail] = createSignal(false)

    const startEdit = () => {
        if (!props.canManage) return
        setDraft(props.item.text)
        setEditing(true)
    }
    const commit = () => {
        props.onEdit(draft())
        setEditing(false)
    }

    const edgeColor = () => priorityColor(props.item.priority)

    return (
        <div
            data-task-id={props.item.id}
            class="bg-element-matte border-element-accent flex flex-col gap-1.5 rounded-md border"
            classList={{ 'p-2': !props.subtask, 'p-1.5': props.subtask }}
            style={edgeColor() ? { 'border-left': `3px solid ${edgeColor()}` } : {}}
        >
            <div class="flex items-start gap-2">
                <Show when={props.canDrag}>
                    <span class="material-symbols-outlined text-sub/40 cursor-grab text-sm" title="Drag to reorder">drag_indicator</span>
                </Show>
                <input type="checkbox" checked={props.item.done} disabled={!props.canManage} onChange={props.onToggle} class="mt-0.5 h-4 w-4 shrink-0" />
                <Show
                    when={editing()}
                    fallback={
                        <span
                            onClick={startEdit}
                            data-testid="todo-item-text"
                            class="min-w-0 flex-1 break-words text-sm"
                            classList={{
                                'text-sub line-through': props.item.done,
                                'text-main': !props.item.done,
                                'cursor-text': props.canManage,
                            }}
                        >
                            {props.item.text}
                        </span>
                    }
                >
                    <input
                        type="text"
                        value={draft()}
                        ref={(el) => queueMicrotask(() => el.focus())}
                        onInput={(e) => setDraft(e.currentTarget.value)}
                        onBlur={commit}
                        onKeyDown={(e) => {
                            if (e.key === 'Enter') commit()
                            else if (e.key === 'Escape') setEditing(false)
                        }}
                        class="bg-element text-main border-element-accent focus:border-highlight min-w-0 flex-1 rounded border px-1.5 py-0.5 text-sm focus:outline-none"
                    />
                </Show>

                <Show when={props.subCount && props.subCount.total > 0}>
                    <span
                        class="text-sub bg-element-accent shrink-0 rounded px-1.5 py-0.5 font-mono text-[10px] font-bold"
                        classList={{ 'text-highlight': props.subCount!.done === props.subCount!.total }}
                        title="Subtasks complete"
                    >
                        {props.subCount!.done}/{props.subCount!.total}
                    </span>
                </Show>
                {/* Keep the hit areas centered on the first line even when the Task wraps. */}
                <div class="-my-1.5 -mr-1.5 flex shrink-0 items-center">
                    <ConnectionsButton kind="task" id={props.item.id} list_id={props.item.list_id} title={props.item.text} />
                    <Show when={props.canManage}>
                        <button
                            onClick={() => setDetail((v) => !v)}
                            title="Details"
                            aria-label={`Details ${props.item.text}`}
                            class="text-sub hover:text-main flex size-8 items-center justify-center rounded-full hover:cursor-pointer hover:bg-element-accent"
                            classList={{ 'text-highlight': detail() }}
                        >
                            <span class="material-symbols-outlined text-base">tune</span>
                        </button>
                        <button
                            onClick={props.onRemove}
                            title="Delete item"
                            aria-label={`Delete item ${props.item.text}`}
                            class="flex size-8 cursor-pointer items-center justify-center rounded-full hover:bg-danger/10"
                        >
                            <span class="material-symbols-outlined text-base opacity-70 hover:opacity-100">close</span>
                        </button>
                    </Show>
                </div>
            </div>

            {/* Chips row: due / recurrence / linked moment. The first two are
                general-list only, so a daily item is never labelled with a
                schedule it has no control over. */}
            <Show when={(!props.daily && (props.item.due_at || props.item.recurrence)) || props.item.moment_id}>
                <div class="flex flex-wrap items-center gap-1 pl-6">
                    <Show when={!props.daily && props.item.due_at}>
                        <span
                            class="flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-bold"
                            classList={{
                                'bg-danger/20 text-danger': isOverdue(props.item),
                                'bg-highlight-strongest/20 text-highlight': isDueToday(props.item),
                                'bg-element-accent text-sub': !isOverdue(props.item) && !isDueToday(props.item),
                            }}
                            title={isOverdue(props.item) ? 'Overdue' : isDueToday(props.item) ? 'Due today' : 'Due'}
                        >
                            <span class="material-symbols-outlined text-[12px]">event</span>
                            {formatDue(props.item.due_at!)}
                        </span>
                    </Show>
                    <Show when={!props.daily && props.item.recurrence}>
                        {/* A completed repeating task stays ticked until its next
                            occurrence comes round and the server unchecks it, so
                            say when that is rather than leaving the due chip beside
                            a done task looking like a contradiction. */}
                        <span
                            class="bg-element-accent text-sub flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-bold"
                            title={
                                props.item.done && props.item.due_at
                                    ? `Repeats ${props.item.recurrence} Â· back on ${formatDue(props.item.due_at)}`
                                    : `Repeats ${props.item.recurrence}`
                            }
                        >
                            <span class="material-symbols-outlined text-[12px]">repeat</span>
                            {props.item.recurrence}
                        </span>
                    </Show>
                    <Show when={props.item.moment_id}>
                        <button
                            onClick={() => props.onOpenMoment?.(props.item.moment_id!)}
                            class="bg-element-accent text-sub hover:text-main flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-bold hover:cursor-pointer"
                            title="Open linked moment"
                        >
                            <span class="material-symbols-outlined text-[12px]">bookmark</span>
                            <MomentLabel id={props.item.moment_id!} />
                        </button>
                    </Show>
                </div>
            </Show>

            {/* Detail editor */}
            <Show when={detail() && props.canManage}>
                <div class="border-element-accent mt-1 flex flex-col gap-2 rounded-md border border-dashed p-2 pl-6">
                    <div class="flex items-center gap-1">
                        <span class="text-sub w-16 text-[10px] font-bold uppercase tracking-wide">Priority</span>
                        <For each={PRIORITIES}>
                            {(p) => (
                                <button
                                    onClick={() => props.onSetPriority(p.v)}
                                    class="rounded px-1.5 py-0.5 text-[10px] font-bold transition-all"
                                    classList={{ 'ring-1 ring-highlight-strongest': props.item.priority === p.v }}
                                    style={p.color ? { background: p.color, color: '#1c1c1c' } : { background: 'var(--color-element-accent, #333)' }}
                                >
                                    {p.label}
                                </button>
                            )}
                        </For>
                    </div>
                    {/* Scheduling is general-list only. On a daily list a due
                        date could only ever be today, and Repeat would be a
                        second, invisible cycle competing with the list's own. */}
                    <Show when={!props.daily}>
                        <div class="flex items-center gap-1">
                            <span class="text-sub w-16 text-[10px] font-bold uppercase tracking-wide">Due</span>
                            <input
                                type="date"
                                value={isoToDateInput(props.item.due_at)}
                                onChange={(e) => props.onSetDue(e.currentTarget.value)}
                                class="bg-element text-main border-element-accent focus:border-highlight min-w-0 flex-1 rounded border px-2 py-1 text-xs focus:outline-none"
                            />
                            <Show when={props.item.due_at}>
                                <button onClick={() => props.onSetDue('')} title="Clear due date" class="text-sub hover:text-danger shrink-0">
                                    <span class="material-symbols-outlined text-sm">close</span>
                                </button>
                            </Show>
                        </div>
                        <div class="flex items-center gap-1">
                            <span class="text-sub w-16 text-[10px] font-bold uppercase tracking-wide">Repeat</span>
                            <select
                                value={props.item.recurrence}
                                onChange={(e) => props.onSetRecurrence(e.currentTarget.value)}
                                class="bg-element text-main border-element-accent min-w-0 flex-1 rounded border px-2 py-1 text-xs focus:outline-none"
                            >
                                <For each={RECURRENCES}>{(r) => <option value={r}>{r === '' ? 'Never' : r}</option>}</For>
                            </select>
                        </div>
                        {/* Only meaningful once the item repeats, so it stays out
                            of the way until then. */}
                        <Show when={props.item.recurrence}>
                            <div class="flex items-center gap-1">
                                <span class="text-sub w-16 text-[10px] font-bold uppercase tracking-wide">Resets</span>
                                <select
                                    value={props.item.reset_mode}
                                    onChange={(e) => props.onSetResetMode(e.currentTarget.value as TodoResetMode)}
                                    title={RESET_MODES.find((m) => m.value === props.item.reset_mode)?.hint}
                                    class="bg-element text-main border-element-accent min-w-0 flex-1 rounded border px-2 py-1 text-xs focus:outline-none"
                                >
                                    <For each={RESET_MODES}>{(m) => <option value={m.value}>{m.label}</option>}</For>
                                </select>
                            </div>
                        </Show>
                    </Show>
                    {/* Reordering is otherwise HTML5 drag-and-drop, which touch
                        browsers do not fire at all, so a phone gets a grip it
                        cannot use. Present only when dragging would be, so this
                        is the same capability by another route. */}
                    <Show when={props.onMoveUp || props.onMoveDown}>
                        <div class="flex items-center gap-1">
                            <span class="text-sub w-16 text-[10px] font-bold uppercase tracking-wide">Order</span>
                            <button
                                onClick={() => props.onMoveUp?.()}
                                disabled={!props.onMoveUp}
                                title="Move up"
                                aria-label={`Move ${props.item.text} up`}
                                class="text-sub hover:text-main disabled:opacity-30 hover:cursor-pointer disabled:cursor-default"
                            >
                                <span class="material-symbols-outlined text-base">arrow_upward</span>
                            </button>
                            <button
                                onClick={() => props.onMoveDown?.()}
                                disabled={!props.onMoveDown}
                                title="Move down"
                                aria-label={`Move ${props.item.text} down`}
                                class="text-sub hover:text-main disabled:opacity-30 hover:cursor-pointer disabled:cursor-default"
                            >
                                <span class="material-symbols-outlined text-base">arrow_downward</span>
                            </button>
                        </div>
                    </Show>
                    <div class="flex items-center gap-1">
                        <span class="text-sub w-16 text-[10px] font-bold uppercase tracking-wide">Moment</span>
                        <Show
                            when={props.item.moment_id}
                            fallback={
                                <button onClick={props.onLinkMoment} class="text-sub hover:text-main flex items-center gap-1 text-xs hover:cursor-pointer">
                                    <span class="material-symbols-outlined text-sm">add_link</span>
                                    Link a moment
                                </button>
                            }
                        >
                            <button onClick={props.onUnlinkMoment} class="text-sub hover:text-danger flex items-center gap-1 text-xs hover:cursor-pointer">
                                <span class="material-symbols-outlined text-sm">link_off</span>
                                Unlink
                            </button>
                        </Show>
                    </div>
                </div>
            </Show>
        </div>
    )
}

// Compact inline input for adding a subtask under a parent item.
const SubtaskAdder: Component<{ onAdd: (text: string) => void }> = (props) => {
    const [draft, setDraft] = createSignal('')
    const submit = () => {
        const text = draft().trim()
        if (!text) return
        props.onAdd(text)
        setDraft('')
    }
    // Same reason as the add-item field above: a form so a touch keyboard's go
    // key has something to submit.
    return (
        <form
            class="flex items-center gap-1"
            onSubmit={(e) => {
                e.preventDefault()
                submit()
            }}
        >
            <span class="material-symbols-outlined text-sub/40 text-sm">subdirectory_arrow_right</span>
            <input
                type="text"
                value={draft()}
                enterkeyhint="done"
                onInput={(e) => setDraft(e.currentTarget.value)}
                onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                        e.preventDefault()
                        submit()
                    }
                }}
                placeholder="Add a subtask..."
                class="bg-element-matte text-main border-element-accent focus:border-highlight w-full rounded border px-2 py-1 text-xs focus:outline-none"
            />
        </form>
    )
}

// Resolves a linked moment's title for the chip (cached).
const MomentLabel: Component<{ id: string }> = (props) => {
    const [title, setTitle] = createSignal(momentTitleCache.get(props.id) ?? 'Moment')
    onMount(async () => {
        if (momentTitleCache.has(props.id)) return
        try {
            const linked = await api.getMoment(props.id)
            const title = linked.title || 'Untitled'
            momentTitleCache.set(props.id, title)
            setTitle(title)
        } catch {
            setTitle('(deleted)')
        }
    })
    return <span class="max-w-24 truncate">{title()}</span>
}

// Minimal searchable moment picker (self-fetching) for linking a moment.
const MomentPickerLite: Component<{ onPick: (id: string) => void; onCreate?: () => void; onClose: () => void }> = (props) => {
    const [query, setQuery] = createSignal('')
    const [moments, setMoments] = createSignal<{ id: string; title: string; content: string }[]>([])
    const [loading, setLoading] = createSignal(true)

    onMount(async () => {
        try {
            const data = (await api.listMoments({ limit: 100 })) ?? []
            setMoments(data.map((m) => ({ id: m.id, title: m.title || 'Untitled', content: m.content })))
        } catch {
            setMoments([])
        } finally {
            setLoading(false)
        }
    })

    const filtered = createMemo(() => {
        const q = query().trim().toLowerCase()
        if (!q) return moments()
        return moments().filter((m) => m.title.toLowerCase().includes(q) || m.content.toLowerCase().includes(q))
    })

    const nav = createListboxNav(filtered, (m) => props.onPick(m.id), props.onClose)

    return (
        <PickerDialog title="Link a moment" onClose={props.onClose}>
                <input
                    autofocus
                    value={query()}
                    onInput={(e) => setQuery(e.currentTarget.value)}
                    onKeyDown={nav.onKeyDown}
                    placeholder="Search moments..."
                    class="bg-element border-element-accent text-main mb-2 w-full rounded-md border px-3 py-2 text-sm focus:outline-none"
                />
                <Show when={props.onCreate}>
                    <button
                        onClick={() => props.onCreate?.()}
                        class="border-highlight-strongest/40 text-highlight hover:bg-highlight-strongest/10 mb-2 flex w-full items-center gap-2 rounded-md border border-dashed px-3 py-2 text-sm font-medium transition-colors hover:cursor-pointer"
                    >
                        <span class="material-symbols-outlined text-base">add</span>
                        Create a new moment to link
                    </button>
                </Show>
                <div ref={nav.setListRef} class="max-h-72 overflow-y-auto">
                <Show when={!loading()} fallback={<p class="text-sub p-2 text-sm">Loading...</p>}>
                        <Show when={filtered().length > 0} fallback={<p class="text-sub/60 p-2 text-sm italic">No matches.</p>}>
                            <For each={filtered()}>
                                {(m, index) => (
                                    <button
                                        onClick={() => props.onPick(m.id)}
                                        onMouseMove={() => nav.setActive(index())}
                                        class="flex w-full flex-col gap-0.5 rounded-md px-3 py-2 text-left transition-colors hover:cursor-pointer"
                                        classList={{
                                            'bg-element-accent': nav.active() === index(),
                                            'hover:bg-element-accent': nav.active() !== index(),
                                        }}
                                    >
                                        {/* w-full: Chromium 130 (Electron 33) does not stretch a
                                            column-flex <button>'s children, so truncate has nothing
                                            finite to clip against unless the width is explicit. */}
                                        <span class="text-main w-full min-w-0 truncate text-sm font-bold">{m.title}</span>
                                        <span class="text-sub w-full min-w-0 line-clamp-1 text-xs">{m.content}</span>
                                    </button>
                                )}
                            </For>
                        </Show>
                    </Show>
                </div>
        </PickerDialog>
    )
}
