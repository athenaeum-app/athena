import {
    For,
    Match,
    Show,
    Switch,
    createEffect,
    createMemo,
    createSignal,
    on,
    onCleanup,
    onMount,
    untrack,
    type Component,
    type JSX,
} from 'solid-js'
import {
    api,
    type TodoList,
    type TodoItem,
    type Canvas,
    type Moment,
    type Project,
    type ProjectCard,
    type ProjectDocument,
} from '../api'
import { agendaHead, formatDue, type AgendaRow, type AgendaScope } from '../agenda'
import { dueMs, projectDeadlines, type ProjectDeadline } from '../projectAgenda'
import { MarkdownText } from './MarkdownText'
import { LinkPreviewRow } from './LinkPreview'
import { CanvasThumbnail } from './CanvasThumbnail'
import { AttachmentList, createVideoGroup } from './AttachmentList'
import { LinkPreviewList } from './LinkPreview'
import { findBareUrls } from '../linkPreviews'
import { stripInlineFormatting } from '../markdownFormatting'
import { prefs } from '../prefs'
import { notifyTodoChanged, todoRevision, todoVersion } from '../todoBus'

// MomentBody renders moment content, interleaving markdown with live embeds of
// moments, todo lists, and canvases (ADR-0013, ADR-0015). An embed is a live
// reference: the token stores only the entity ID and the current state is
// fetched at render time. Token syntax (on or within a line):
//
//     [[<uuid>]]           moment  → compact card, opens the focused reader
//     ::todo:<uuid>::      todo    → live card, items checkable inline
//     ::canvas:<uuid>::    canvas  → compact card, opens the canvas board
//     ::project:<uuid>::   project → summary card: progress + overview excerpt
//     ::doc:<uuid>::       document → compact card: title + excerpt, opens the Hub
//     ::task:<uuid>::      task    → one row: a to-do item, tickable inline
//     ::card:<uuid>::      card    → one row: a project card, tickable inline
//     ::agenda:<scope>::   agenda  → live card: what is due, tickable inline
//
// The agenda is the one token that does not name an entity: its second segment
// is a scope (all, tasks, projects) and what it resolves to is a query over
// everything you own (ADR-0021).
//
// Moment previews are NON-RECURSIVE (a flattened excerpt, never a nested
// MomentBody) so an embed cycle is structurally impossible (ADR-0015).
// Unknown/deleted/forbidden entities render a small "unavailable" chip.
//
// With the inlineLinkPreviews pref on, a bare URL is a fourth kind of split: the
// URL text is replaced by its preview card and the content resumes below it.

type EmbedKind = 'moment' | 'todo' | 'canvas' | 'project' | 'doc' | 'task' | 'card' | 'agenda'

export type Part =
    | { type: 'md'; text: string }
    // id is the entity's, except on an agenda, where it is the scope.
    | { type: 'embed'; kind: EmbedKind; id: string }
    | { type: 'attachments'; urls: string[] }
    | { type: 'links'; urls: string[] }

// What an id inside a token may look like. Not a uuid pattern: a legacy moment
// keeps the id v1 gave it, which the importer carried over verbatim, so ids
// like `moment_awjohd219uyqw9dq2` sit in the same table as the uuids and the
// picker offers them like any other moment. Word characters and dashes only,
// which is what stops a `[[` in prose from running off into the sentence.
const ID = '[A-Za-z0-9_-]{6,}'

// The agenda's scopes. Written out rather than matched as an id: they are
// three known words, not addresses, and a typo should stay text rather than
// render an agenda of nothing.
const SCOPE = 'all|tasks|projects'

// Matches an entity token, an agenda token, OR a [[moment]] reference. Capture
// groups: 1 = the kind, 2 = its id; 3 = the agenda's scope, absent on a bare
// ::agenda:: which means all of it; 4 = moment id (for the [[id]] form).
const TOKEN = new RegExp(
    `::(todo|canvas|project|doc|task|card):(${ID})::|::agenda(?::(${SCOPE}))?::|\\[\\[(${ID})\\]\\]`,
    'g',
)

// The same shape with the kind left open, for text that only needs the tokens
// gone rather than rendered. Deliberately looser than TOKEN: a kind this build
// does not draw a card for is still a token, and leaving its raw text in a
// preview or a reply line is worse than dropping it.
const ANY_TOKEN = new RegExp(`::\\w+:${ID}::|::agenda(?::\\w+)?::|\\[\\[${ID}\\]\\]`, 'g')

// Drop every embed token from a piece of content. Exported because three
// places need markdown with no live embeds in it: the swiper preview card, the
// line a chat reply draws of the message it answers, and a flattened excerpt.
// Each one used to carry its own copy of the pattern, and each copy went stale
// on its own.
export function stripEmbedTokens(content: string): string {
    return (content || '').replace(ANY_TOKEN, '')
}

// A fenced code block, by its opening line. Up to three spaces of indent, then
// three or more backticks or tildes.
const FENCE = /^[ \t]{0,3}(`{3,}|~{3,})/

type Span = [start: number, end: number]

// Where the renderer will see code rather than prose. An embed token inside a
// code block is the author showing what a token looks like, so rendering a live
// card for it is exactly backwards, and the token disappears from the code
// sample it was meant to be. Scanned on the raw source because that is the only
// place a fence still exists: by the time markdown has run, the token has
// already been cut out of the text.
function codeSpans(source: string): Span[] {
    const fences: Span[] = []
    let offset = 0
    let open: { marker: string; start: number } | null = null

    for (const line of source.split('\n')) {
        const end = offset + line.length
        const fence = FENCE.exec(line)
        if (open) {
            // A closing fence is the same character, at least as long, and
            // carries nothing else on its line.
            if (
                fence &&
                fence[1][0] === open.marker[0] &&
                fence[1].length >= open.marker.length &&
                line.slice(fence[0].length).trim() === ''
            ) {
                fences.push([open.start, end])
                open = null
            }
        } else if (fence) {
            open = { marker: fence[1], start: offset }
        }
        offset = end + 1
    }
    // An unclosed fence runs to the end of the content, which is how markdown
    // reads it too.
    if (open) fences.push([open.start, source.length])

    const spans = [...fences]
    let from = 0
    for (const [start, end] of fences) {
        collectCodeSpans(source, from, start, spans)
        from = end
    }
    collectCodeSpans(source, from, source.length, spans)
    return spans
}

// Inline code spans between `from` and `to`: a run of backticks closed by a run
// of exactly the same length, per CommonMark.
function collectCodeSpans(source: string, from: number, to: number, into: Span[]): void {
    let at = from
    while (at < to) {
        if (source[at] !== '`') {
            at++
            continue
        }
        let afterOpen = at
        while (afterOpen < to && source[afterOpen] === '`') afterOpen++
        const size = afterOpen - at

        let scan = afterOpen
        let closed = false
        while (scan < to) {
            if (source[scan] !== '`') {
                scan++
                continue
            }
            let afterClose = scan
            while (afterClose < to && source[afterClose] === '`') afterClose++
            if (afterClose - scan === size) {
                into.push([at, afterClose])
                at = afterClose
                closed = true
                break
            }
            scan = afterClose
        }
        // Backticks that never close are literal text, and so is what follows.
        if (!closed) at = afterOpen
    }
}

const THEMATIC_BREAK = /^[ \t]{0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/m
const TRAILING_BULLET = /(?:^|\n)[ \t]*(?:[-*+]|\d+[.)])[ \t]*$/

// Text that only ever existed to carry links which are now cards: whitespace,
// list bullets, blockquote markers. A run of links written as a bullet list is
// still a run, and leaving the markers behind renders a column of empty bullets
// beside the row. A thematic break is real content and stops the run.
function isScaffold(text: string): boolean {
    if (THEMATIC_BREAK.test(text)) return false
    return text.replace(/\d+[.)]/g, '').replace(/[\s>*+-]/g, '') === ''
}

export function parse(content: string, inlineLinks = false): Part[] {
    const cuts: { start: number; end: number; part: Part }[] = []
    const code = codeSpans(content)
    const isCode = (at: number) => code.some(([start, end]) => at >= start && at < end)

    // Image syntax stays in Markdown. File labels alone cannot tell us which
    // uploads need a player, so keep the run together until metadata arrives.
    const attachment = /\[[^\]\n]*\]\((\/api\/v1\/assets\/[0-9a-fA-F-]{6,})\)/g
    for (const match of content.matchAll(attachment)) {
        const prefix = content[match.index - 1]
        if (prefix === '!' || prefix === '\\' || isCode(match.index)) continue
        const previous = cuts.at(-1)
        const end = match.index + match[0].length
        if (previous?.part.type === 'attachments' && !content.slice(previous.end, match.index).trim()) {
            previous.part.urls.push(match[1])
            previous.end = end
        } else {
            cuts.push({ start: match.index, end, part: { type: 'attachments', urls: [match[1]] } })
        }
    }

    TOKEN.lastIndex = 0
    let m: RegExpExecArray | null
    while ((m = TOKEN.exec(content)) !== null) {
        if (isCode(m.index)) continue
        const part: Part = m[4]
            ? { type: 'embed', kind: 'moment', id: m[4] }
            : m[1]
              ? { type: 'embed', kind: m[1] as Exclude<EmbedKind, 'moment' | 'agenda'>, id: m[2] }
              : { type: 'embed', kind: 'agenda', id: m[3] || 'all' }
        cuts.push({ start: m.index, end: m.index + m[0].length, part })
    }
    if (inlineLinks) {
        for (const u of findBareUrls(content)) {
            // A url in a code sample is being shown, not linked, for the same
            // reason a token there is being shown.
            if (isCode(u.start)) continue
            cuts.push({ start: u.start, end: u.end, part: { type: 'links', urls: [u.url] } })
        }
    }
    cuts.sort((a, b) => a.start - b.start)

    const parts: Part[] = []
    let last = 0
    for (const cut of cuts) {
        if (cut.start < last) continue
        if (cut.start > last) parts.push({ type: 'md', text: content.slice(last, cut.start) })
        parts.push(cut.part)
        last = cut.end
    }
    if (last < content.length) parts.push({ type: 'md', text: content.slice(last) })
    return inlineLinks ? mergeLinkRuns(parts) : parts
}

// Links written back to back collapse into one row. The text between them has
// to be scaffolding: any real words mean the author was introducing each link
// separately, and a shared row would put both cards above the words for one.
function mergeLinkRuns(parts: Part[]): Part[] {
    const kept: Part[] = []
    parts.forEach((part, i) => {
        const nextIsLinks = parts[i + 1]?.type === 'links'
        if (part.type === 'md' && isScaffold(part.text)) {
            if (parts[i - 1]?.type === 'links' || nextIsLinks) return
        }
        if (part.type === 'md' && nextIsLinks) {
            kept.push({ type: 'md', text: part.text.replace(TRAILING_BULLET, '') })
            return
        }
        kept.push(part)
    })

    const out: Part[] = []
    for (const part of kept) {
        const prev = out[out.length - 1]
        if (part.type === 'links' && prev?.type === 'links') {
            out[out.length - 1] = { type: 'links', urls: [...prev.urls, ...part.urls] }
            continue
        }
        out.push(part)
    }
    return out
}

// excerpt flattens moment markdown to a short plain-text summary for compact
// previews: strips embed tokens, images, and light markdown syntax so a moment
// preview never recurses into another render (ADR-0015). Exported because the
// canvas draws the same flattened summary on a node too small for a body.
export function excerpt(content: string, max = 180): string {
    let text = stripEmbedTokens(content)
    text = text.replace(/!\[[^\]]*\]\([^)]*\)/g, '') // images
    text = stripInlineFormatting(text) // ==mark==, ++underline++, [text]{color=x}
    text = text.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1') // links, reduced to their text
    text = text.replace(/[#>*_`~]/g, '') // light markdown syntax
    text = text.replace(/\s+/g, ' ').trim()
    return text.length > max ? text.slice(0, max).trimEnd() + '…' : text
}

export interface MomentBodyProps {
    content: string
    class?: string
    resolveRef?: (id: string) => string | undefined
    onOpenMoment?: (id: string) => void
    onOpenTodo?: (id: string) => void
    onOpenCanvas?: (id: string) => void
    onOpenProject?: (id: string) => void
    // A document is addressed by its own id but only reachable through its
    // project's Hub, so the embed hands both back rather than making the host
    // look the owner up a second time.
    onOpenDoc?: (id: string, projectId: string) => void
    // Set on the body rendered inside a moment preview. It is the whole of the
    // depth cap: a nested body draws its own moment references as compact
    // cards, so a cycle terminates on the second hop (ADR-0017).
    nested?: boolean
    // Overrides the inlineLinkPreviews reading preference for this body. A
    // canvas node is smaller than one preview card and every card is a fetch,
    // so the board turns them off whatever the reader chose for the feed.
    inlineLinks?: boolean
}

export const MomentBody: Component<MomentBodyProps> = (props) => {
    const parts = createMemo(() => parse(props.content || '', props.inlineLinks ?? prefs().inlineLinkPreviews))
    const group = createVideoGroup(() => parts().flatMap(part => part.type === 'attachments' ? part.urls : []))
    return (
        <div class="flex w-full flex-col gap-2">
            <For each={parts()}>
                {(part) => (
                    <Switch>
                        <Match when={part.type === 'md' ? part : null}>
                            {(md) => (
                                <Show when={md().text.trim()}>
                                    <MarkdownText content={md().text} class={props.class} />
                                </Show>
                            )}
                        </Match>
                        <Match when={part.type === 'attachments' ? part : null}>
                            {(run) => <AttachmentList urls={run().urls} group={group} />}
                        </Match>
                        <Match when={part.type === 'links' ? part : null}>
                            {(links) => <LinkPreviewRow urls={links().urls} />}
                        </Match>
                        <Match when={part.type === 'embed' && part.kind === 'moment' ? part : null}>
                            {(e) => (
                                <MomentEmbed
                                    id={e().id}
                                    onOpen={props.onOpenMoment}
                                    onOpenTodo={props.onOpenTodo}
                                    onOpenCanvas={props.onOpenCanvas}
                                    onOpenProject={props.onOpenProject}
                                    onOpenDoc={props.onOpenDoc}
                                    resolveRef={props.resolveRef}
                                    nested={props.nested}
                                />
                            )}
                        </Match>
                        <Match when={part.type === 'embed' && part.kind === 'todo' ? part : null}>
                            {(e) => <TodoEmbed id={e().id} onOpen={props.onOpenTodo} />}
                        </Match>
                        <Match when={part.type === 'embed' && part.kind === 'canvas' ? part : null}>
                            {(e) => <CanvasEmbed id={e().id} onOpen={props.onOpenCanvas} />}
                        </Match>
                        <Match when={part.type === 'embed' && part.kind === 'project' ? part : null}>
                            {(e) => <ProjectEmbed id={e().id} onOpen={props.onOpenProject} />}
                        </Match>
                        <Match when={part.type === 'embed' && part.kind === 'doc' ? part : null}>
                            {(e) => <DocEmbed id={e().id} onOpen={props.onOpenDoc} />}
                        </Match>
                        <Match when={part.type === 'embed' && part.kind === 'task' ? part : null}>
                            {(e) => <TaskEmbed id={e().id} onOpen={props.onOpenTodo} />}
                        </Match>
                        <Match when={part.type === 'embed' && part.kind === 'card' ? part : null}>
                            {(e) => <CardEmbed id={e().id} onOpen={props.onOpenProject} />}
                        </Match>
                        <Match when={part.type === 'embed' && part.kind === 'agenda' ? part : null}>
                            {(e) => (
                                <AgendaEmbed
                                    scope={e().id as AgendaScope}
                                    onOpenTodo={props.onOpenTodo}
                                    onOpenProject={props.onOpenProject}
                                />
                            )}
                        </Match>
                    </Switch>
                )}
            </For>
        </div>
    )
}

// ---- the agenda ----

// How many rows an agenda embed draws before it stops and says how many it left
// off. An agenda inside a paragraph has to end somewhere, and a dozen is about
// as far as one reads as a glance rather than as a second screen.
const AGENDA_LIMIT = 12

const AGENDA_LABELS: Record<AgendaScope, string> = {
    all: 'Agenda',
    tasks: 'Agenda, tasks',
    projects: 'Agenda, project work',
}

// One fetch of the to-do lists behind every agenda embed in a body, short-lived
// for the same reason the document index is. Keyed on the todo bus as well as
// on time, so a tick anywhere drops it rather than serving a list that is known
// to be a tick out of date.
const AGENDA_TTL_MS = 30_000

let todoCache: { at: number; revision: number; lists: Promise<TodoList[]> } | null = null

function agendaLists(): Promise<TodoList[]> {
    // untracked: this is called from an effect that already watches the bus,
    // and reading it here as well would only re-run that effect.
    const revision = untrack(todoRevision)
    if (todoCache && todoCache.revision === revision && Date.now() - todoCache.at < AGENDA_TTL_MS) return todoCache.lists
    const lists = api
        .listTodos()
        .then((loaded) => loaded ?? [])
        .catch((err) => {
            todoCache = null
            throw err
        })
    todoCache = { at: Date.now(), revision, lists }
    return lists
}

// The agenda, live, inside whatever is hosting it: everything open with a date
// on it, grouped the way the Tasks module groups it, off the same module so the
// two cannot disagree. The scope decides which halves are fetched at all, so a
// tasks agenda in a document costs nothing from the projects side.
const AgendaEmbed: Component<{
    scope: AgendaScope
    onOpenTodo?: (id: string) => void
    onOpenProject?: (id: string) => void
}> = (props) => {
    const [lists, setLists] = createSignal<TodoList[]>([])
    const [deadlines, setDeadlines] = createSignal<ProjectDeadline[]>([])
    const [state, setState] = createSignal<'loading' | 'ready' | 'failed'>('loading')

    const load = async () => {
        try {
            const [todoLists, projects] = await Promise.all([
                props.scope === 'projects' ? Promise.resolve([] as TodoList[]) : agendaLists(),
                props.scope === 'tasks' ? Promise.resolve([] as Project[]) : projectsSnapshot(),
            ])
            setLists(todoLists)
            setDeadlines(projectDeadlines(projects))
            setState('ready')
        } catch {
            setState('failed')
        }
    }
    // on the scope, not onMount: a canvas node's token can be rewritten under a
    // mounted card, which swaps which halves this is asking for.
    createEffect(
        on(
            () => props.scope,
            () => {
                setState('loading')
                void load()
            },
        ),
    )
    // A tick anywhere (the board, another embed, this one) changes what is
    // outstanding, so the card refetches rather than staying as it was until
    // whatever hosts it is saved again.
    createEffect(
        on(todoRevision, (_revision, previous) => {
            if (previous !== undefined) void load()
        }),
    )

    const head = () => agendaHead(lists(), deadlines(), AGENDA_LIMIT, { scope: props.scope })

    // Ticking one off drops it from the agenda, which is the whole gesture: an
    // agenda is what is left. Optimistic, and a failure reloads rather than
    // guessing what the server kept.
    const tick = async (item: TodoItem) => {
        setLists((all) =>
            all.map((list) => ({ ...list, items: (list.items || []).map((i) => (i.id === item.id ? { ...i, done: true } : i)) })),
        )
        try {
            await api.updateTodoItem(item.id, { done: true })
            notifyTodoChanged(item.list_id)
        } catch {
            void load()
        }
    }

    return (
        <Show when={state() !== 'failed'} fallback={<UnavailableChip icon="event_upcoming" label="Agenda unavailable" />}>
            <CardShell icon="event_upcoming" label={AGENDA_LABELS[props.scope]}>
                <Show when={state() === 'ready'} fallback={<p class="text-sub/60 text-sm italic">Reading the agenda…</p>}>
                    <Show when={head().total > 0} fallback={<p class="text-sub/60 text-sm italic">Nothing due.</p>}>
                        <div data-testid="agenda-embed" class="flex flex-col gap-3">
                            <For each={head().buckets}>
                                {(bucket) => (
                                    <div class="flex flex-col gap-1">
                                        <p
                                            class="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-widest"
                                            classList={{
                                                'text-danger': bucket.key === 'overdue',
                                                'text-highlight': bucket.key === 'today',
                                                'text-sub/70': bucket.key !== 'overdue' && bucket.key !== 'today',
                                            }}
                                        >
                                            {bucket.label}
                                            <span class="bg-element-accent text-sub rounded-full px-1.5 text-[10px]">{bucket.rows.length}</span>
                                        </p>
                                        <For each={bucket.rows}>
                                            {(row) => (
                                                <AgendaEmbedRow
                                                    row={row}
                                                    overdue={bucket.key === 'overdue'}
                                                    onTick={tick}
                                                    onOpenTodo={props.onOpenTodo}
                                                    onOpenProject={props.onOpenProject}
                                                />
                                            )}
                                        </For>
                                    </div>
                                )}
                            </For>
                            <Show when={head().hidden > 0}>
                                <p class="text-sub/60 text-xs">and {head().hidden} more after these</p>
                            </Show>
                        </div>
                    </Show>
                </Show>
            </CardShell>
        </Show>
    )
}

// One line of the agenda. A task is ticked off where it stands; a project card
// is not, because a card is finished on the board, where dismissing, moving and
// the graveyard all live.
const AgendaEmbedRow: Component<{
    row: AgendaRow
    overdue: boolean
    onTick: (item: TodoItem) => void
    onOpenTodo?: (id: string) => void
    onOpenProject?: (id: string) => void
}> = (props) => {
    const due = (
        <span
            class="shrink-0 rounded px-1.5 py-0.5 text-[11px] font-bold"
            classList={{ 'bg-danger/20 text-danger': props.overdue, 'bg-element-accent text-sub': !props.overdue }}
        >
            {formatDue(props.row.dueAt)}
        </span>
    )
    return (
        <Show
            when={props.row.kind === 'task' ? props.row : null}
            fallback={
                <Show when={props.row.kind === 'project' ? props.row : null}>
                    {(row) => (
                        <button
                            type="button"
                            onClick={() => props.onOpenProject?.(row().deadline.projectId)}
                            onPointerDown={(e) => e.stopPropagation()}
                            disabled={!props.onOpenProject}
                            class="flex items-center gap-2 text-left"
                            classList={{ 'hover:cursor-pointer': !!props.onOpenProject }}
                            title={props.onOpenProject ? `Open ${row().deadline.projectTitle}` : undefined}
                        >
                            <span class="material-symbols-outlined shrink-0 text-base" style={{ color: row().deadline.accent }}>
                                {row().deadline.kind === 'milestone' ? 'flag' : row().deadline.icon}
                            </span>
                            <span class="min-w-0 flex-1">
                                <span class="text-main block truncate text-sm">{row().deadline.title}</span>
                                <span class="text-sub/70 block truncate text-[11px]">
                                    {row().deadline.projectTitle}
                                    <Show when={row().deadline.kind === 'milestone'} fallback={<Show when={row().deadline.milestoneTitle}>{` · ${row().deadline.milestoneTitle}`}</Show>}>
                                        {` · milestone · ${row().deadline.done}/${row().deadline.total} done`}
                                    </Show>
                                </span>
                            </span>
                            {due}
                        </button>
                    )}
                </Show>
            }
        >
            {(row) => (
                <div class="flex items-center gap-2">
                    {/* Canvas nodes drag from anywhere on their body, so a tick
                        has to tick rather than start a drag. */}
                    <button
                        type="button"
                        onClick={() => props.onTick(row().item)}
                        onPointerDown={(e) => e.stopPropagation()}
                        title="Tick it off"
                        class="text-sub hover:text-main shrink-0 hover:cursor-pointer"
                    >
                        <span class="material-symbols-outlined text-base">check_box_outline_blank</span>
                    </button>
                    <button
                        type="button"
                        onClick={() => props.onOpenTodo?.(row().item.list_id)}
                        onPointerDown={(e) => e.stopPropagation()}
                        disabled={!props.onOpenTodo}
                        class="min-w-0 flex-1 text-left"
                        classList={{ 'hover:cursor-pointer': !!props.onOpenTodo }}
                        title={props.onOpenTodo ? `Open ${row().listTitle}` : undefined}
                    >
                        <span class="text-main block truncate text-sm">{row().item.text}</span>
                        <span class="text-sub/70 block truncate text-[11px]">{row().listTitle}</span>
                    </button>
                    {due}
                </div>
            )}
        </Show>
    )
}

// ---- one piece of work ----

// A task and a project card read the same way: a thing to do, where it lives,
// and a date if it has one. Both embeds draw this row, so the two cannot drift
// apart, and it is the shape the Projects Overview agenda already uses, because
// one piece of work is a line rather than a card full of chrome.
const WorkRow: Component<{
    testid: string
    icon: string
    // The project's colour on a card. A task has no colour of its own.
    accent?: string
    title: string
    // Its list, or its project and milestone.
    where: string
    done: boolean
    dueAt?: string
    onToggle: () => void
    onOpen?: () => void
    openTitle?: string
}> = (props) => {
    const overdue = () => !props.done && !!props.dueAt && dueMs(props.dueAt) < new Date().setHours(0, 0, 0, 0)
    return (
        <div
            data-embed-card
            data-testid={props.testid}
            class="bg-element-matte border-element-accent flex items-center gap-2 overflow-hidden rounded-lg border p-2.5"
        >
            {/* Canvas nodes drag from anywhere on their body, so a tick has to
                tick rather than start a drag. */}
            <button
                type="button"
                onClick={props.onToggle}
                onPointerDown={(e) => e.stopPropagation()}
                title={props.done ? 'Put it back' : 'Tick it off'}
                class="text-sub hover:text-main flex shrink-0 items-center hover:cursor-pointer"
            >
                <span class="material-symbols-outlined text-lg">
                    {props.done ? 'check_box' : 'check_box_outline_blank'}
                </span>
            </button>
            <span class="material-symbols-outlined flex shrink-0 items-center text-base" style={{ color: props.accent }}>
                {props.icon}
            </span>
            <button
                type="button"
                onClick={() => props.onOpen?.()}
                onPointerDown={(e) => e.stopPropagation()}
                disabled={!props.onOpen}
                class="min-w-0 flex-1 text-left"
                classList={{ 'hover:cursor-pointer': !!props.onOpen }}
                title={props.openTitle}
            >
                <span class="text-main block truncate text-sm" classList={{ 'line-through opacity-60': props.done }}>
                    {props.title}
                </span>
                <span class="text-sub/70 block truncate text-[11px]">{props.where}</span>
            </button>
            <Show when={props.done}>
                <span class="bg-element-accent text-sub/70 shrink-0 rounded px-1.5 py-0.5 text-[11px] font-bold">Done</span>
            </Show>
            <Show when={!props.done && props.dueAt}>
                {(due) => (
                    <span
                        class="shrink-0 rounded px-1.5 py-0.5 text-[11px] font-bold"
                        classList={{ 'bg-danger/20 text-danger': overdue(), 'bg-element-accent text-sub': !overdue() }}
                    >
                        {formatDue(due())}
                    </span>
                )}
            </Show>
        </div>
    )
}

type TaskEntry = { list: TodoList; item: TodoItem }

// One to-do item, live. The item has no endpoint of its own, so it is found in
// the same lists the agenda embed reads: a body holding an agenda and three
// tasks still costs one fetch.
//
// undefined = still loading, null = gone or forbidden.
const TaskEmbed: Component<{ id: string; onOpen?: (id: string) => void }> = (props) => {
    const [entry, setEntry] = createSignal<TaskEntry | null | undefined>(undefined)

    const load = async () => {
        const wanted = props.id
        try {
            const lists = await agendaLists()
            let found: TaskEntry | null = null
            for (const list of lists) {
                const item = (list.items || []).find((i) => i.id === wanted)
                if (item) {
                    found = { list, item }
                    break
                }
            }
            // A slower answer for an id we no longer point at must not land.
            if (props.id === wanted) setEntry(found)
        } catch {
            if (props.id === wanted) setEntry(null)
        }
    }

    // on the id, not onMount: a canvas node's token can be rewritten under a
    // mounted card, which swaps which task this is.
    createEffect(
        on(
            () => props.id,
            () => {
                setEntry(undefined)
                void load()
            },
        ),
    )
    // Ticked on the board, in an agenda, or in another embed of the same task:
    // all of them are this row changing, so the row refetches rather than
    // waiting to be remounted.
    createEffect(
        on(todoRevision, (_revision, previous) => {
            if (previous !== undefined) void load()
        }),
    )

    // Both ways. The row stays on the page after it is ticked, unlike an agenda
    // row, so the tick that finished it has to be the one that undoes it.
    const toggle = async (found: TaskEntry) => {
        const done = !found.item.done
        setEntry({ ...found, item: { ...found.item, done } })
        try {
            await api.updateTodoItem(found.item.id, { done })
            notifyTodoChanged(found.item.list_id)
        } catch {
            void load()
        }
    }

    return (
        <Show
            when={entry()}
            fallback={
                <Show when={entry() === null} fallback={<UnavailableChip icon="task_alt" label="Loading task…" />}>
                    <UnavailableChip icon="task_alt" label="Task unavailable" />
                </Show>
            }
        >
            {(found) => (
                <WorkRow
                    testid="task-embed"
                    icon="task_alt"
                    title={found().item.text || 'Untitled task'}
                    where={found().list.title || 'Untitled list'}
                    done={found().item.done}
                    dueAt={found().item.due_at}
                    onToggle={() => void toggle(found())}
                    onOpen={props.onOpen ? () => props.onOpen!(found().list.id) : undefined}
                    openTitle={props.onOpen ? `Open ${found().list.title || 'the list'}` : undefined}
                />
            )}
        </Show>
    )
}

type CardEntry = { project: Project; card: ProjectCard; milestoneTitle?: string }

// One project card, live, resolved off the same projects snapshot the document
// and agenda embeds read (ADR-0020).
const CardEmbed: Component<{ id: string; onOpen?: (id: string) => void }> = (props) => {
    const [entry, setEntry] = createSignal<CardEntry | null | undefined>(undefined)

    const load = async () => {
        const wanted = props.id
        try {
            const projects = await projectsSnapshot()
            let found: CardEntry | null = null
            for (const project of projects) {
                const card = (project.cards || []).find((c) => c.id === wanted)
                if (card) {
                    found = {
                        project,
                        card,
                        milestoneTitle: project.milestones.find((m) => m.id === card.milestone_id)?.title,
                    }
                    break
                }
            }
            if (props.id === wanted) setEntry(found)
        } catch {
            if (props.id === wanted) setEntry(null)
        }
    }

    createEffect(
        on(
            () => props.id,
            () => {
                setEntry(undefined)
                void load()
            },
        ),
    )

    const toggle = async (found: CardEntry) => {
        const done = !found.card.done
        setEntry({ ...found, card: { ...found.card, done } })
        try {
            const updated = await api.updateProjectCard(found.card.id, { done })
            setEntry({ ...found, card: updated })
            // The snapshot behind every project-side embed now says the wrong
            // thing about this card. Projects have no change bus of their own,
            // so dropping it is how the next reader gets the truth rather than
            // a minute-old copy.
            clearProjectDocumentCache()
        } catch {
            void load()
        }
    }

    return (
        <Show
            when={entry()}
            fallback={
                <Show when={entry() === null} fallback={<UnavailableChip icon="move_to_inbox" label="Loading card…" />}>
                    <UnavailableChip icon="move_to_inbox" label="Card unavailable" />
                </Show>
            }
        >
            {(found) => (
                <WorkRow
                    testid="card-embed"
                    icon={found().project.icon || 'move_to_inbox'}
                    accent={found().project.accent}
                    title={found().card.title || 'Untitled card'}
                    where={[found().project.title || 'Untitled project', found().milestoneTitle].filter(Boolean).join(' · ')}
                    done={found().card.done}
                    dueAt={found().card.due_at}
                    onToggle={() => void toggle(found())}
                    onOpen={props.onOpen ? () => props.onOpen!(found().project.id) : undefined}
                    openTitle={props.onOpen ? `Open ${found().project.title || 'the project'}` : undefined}
                />
            )}
        </Show>
    )
}

// A clickable embed card. Keyboard-accessible (Enter/Space) when onOpen is set.
const CardShell: Component<{
    icon: string
    label: string
    onOpen?: () => void
    children?: JSX.Element
}> = (props) => {
    const interactive = () => !!props.onOpen
    return (
        <div
            role={interactive() ? 'button' : undefined}
            tabindex={interactive() ? 0 : undefined}
            onClick={() => props.onOpen?.()}
            onKeyDown={(e) => {
                if (props.onOpen && (e.key === 'Enter' || e.key === ' ')) {
                    e.preventDefault()
                    props.onOpen()
                }
            }}
            // The card draws its own surface, so a host tinting the text around
            // it (a coloured canvas node) has to stop at this boundary.
            data-embed-card
            class="bg-element-matte border-element-accent rounded-lg border p-3 transition-colors"
            classList={{ 'hover:border-highlight cursor-pointer': interactive() }}
        >
            <div class="text-sub mb-2 flex items-center gap-1.5 text-xs font-bold uppercase tracking-widest">
                <span class="material-symbols-outlined text-sm">{props.icon}</span>
                <span class="truncate">{props.label}</span>
                <Show when={interactive()}>
                    <span class="material-symbols-outlined ml-auto text-sm opacity-50">open_in_new</span>
                </Show>
            </div>
            {props.children}
        </div>
    )
}

const UnavailableChip: Component<{ icon: string; label: string }> = (props) => (
    <span
        data-embed-card
        class="bg-element border-element-accent text-sub/70 inline-flex items-center gap-1.5 rounded-md border border-dashed px-2 py-1 text-xs font-bold"
    >
        <span class="material-symbols-outlined text-sm">{props.icon}</span>
        {props.label}
    </span>
)

// The referenced moment rendered the way the main column renders it, clipped to
// a share of the window. Only ever one level deep: the body inside is `nested`,
// so its own references fall back to the compact card (ADR-0017).
const MomentPreview: Component<{
    moment: Moment
    resolveRef?: (id: string) => string | undefined
    onOpenMoment?: (id: string) => void
    onOpenTodo?: (id: string) => void
    onOpenCanvas?: (id: string) => void
    onOpenProject?: (id: string) => void
    onOpenDoc?: (id: string, projectId: string) => void
}> = (props) => {
    const [clipped, setClipped] = createSignal(false)
    let frame: HTMLDivElement | undefined
    let content: HTMLDivElement | undefined

    onMount(() => {
        if (!frame || !content || typeof ResizeObserver === 'undefined') return
        // The frame is what stops growing, so the content is what has to be
        // watched: an image or an embed landing late is exactly when a preview
        // crosses the line from whole to clipped.
        const check = () => setClipped(content!.offsetHeight > frame!.clientHeight + 1)
        const observer = new ResizeObserver(check)
        observer.observe(content)
        onCleanup(() => observer.disconnect())
    })

    return (
        // Clicks stay inside: the preview holds real links, images that open the
        // lightbox and checkable todo rows, and the card's own open-the-reader
        // handler would fire under every one of them. The header still opens it.
        <div
            data-testid="moment-preview"
            onClick={(e) => e.stopPropagation()}
            ref={frame}
            class="relative overflow-hidden"
            style={{ 'max-height': `${prefs().momentEmbedPreviewHeight}vh` }}
        >
            <div ref={content}>
                <MomentBody
                    content={props.moment.content}
                    class="text-sub text-sm"
                    nested
                    resolveRef={props.resolveRef}
                    onOpenMoment={props.onOpenMoment}
                    onOpenTodo={props.onOpenTodo}
                    onOpenCanvas={props.onOpenCanvas}
                    onOpenProject={props.onOpenProject}
                    onOpenDoc={props.onOpenDoc}
                />
                <LinkPreviewList content={props.moment.content} />
            </div>
            <Show when={clipped()}>
                <div class="from-element-matte pointer-events-none absolute inset-x-0 bottom-0 h-10 bg-gradient-to-t to-transparent" />
            </Show>
        </div>
    )
}

const MomentEmbed: Component<{
    id: string
    onOpen?: (id: string) => void
    onOpenTodo?: (id: string) => void
    onOpenCanvas?: (id: string) => void
    onOpenProject?: (id: string) => void
    onOpenDoc?: (id: string, projectId: string) => void
    resolveRef?: (id: string) => string | undefined
    nested?: boolean
}> = (props) => {
    const [moment, setMoment] = createSignal<Moment | null | undefined>(undefined)
    // A preview inside a preview is the cycle, so depth decides this before the
    // pref does.
    const preview = () => prefs().momentEmbedPreview && !props.nested
    onMount(async () => {
        try {
            setMoment((await api.getMoment(props.id)) ?? null)
        } catch {
            setMoment(null)
        }
    })
    return (
        <Show
            when={moment()}
            fallback={
                <Show
                    when={moment() === null}
                    fallback={<CardShell icon="description" label="Loading moment…" />}
                >
                    <UnavailableChip icon="description" label="Moment unavailable" />
                </Show>
            }
        >
            {(mo) => (
                <CardShell
                    icon="description"
                    label={mo().title || props.resolveRef?.(props.id) || 'Untitled'}
                    onOpen={props.onOpen ? () => props.onOpen!(props.id) : undefined}
                >
                    <Show
                        when={preview()}
                        fallback={
                            <Show when={excerpt(mo().content)}>
                                <p class="text-sub line-clamp-3 text-sm">{excerpt(mo().content)}</p>
                            </Show>
                        }
                    >
                        <MomentPreview
                            moment={mo()}
                            resolveRef={props.resolveRef}
                            onOpenMoment={props.onOpen}
                            onOpenTodo={props.onOpenTodo}
                            onOpenCanvas={props.onOpenCanvas}
                            onOpenProject={props.onOpenProject}
                            onOpenDoc={props.onOpenDoc}
                        />
                    </Show>
                </CardShell>
            )}
        </Show>
    )
}

// The live half of a todo embed, split out from the card so the canvas can put
// the same checkable list inside a node instead of the feed's card chrome. It
// owns the fetch because "which list" is reactive there: replacing a canvas
// node's referenced list swaps the id under a mounted component.
//
// undefined = still loading, null = gone or forbidden.
export function createTodoEmbed(id: () => string) {
    const [list, setList] = createSignal<TodoList | null | undefined>(undefined)
    const fetchList = async () => {
        const wanted = id()
        try {
            const fetched = (await api.getTodoList(wanted)) ?? null
            // A slower answer for a list we no longer point at must not land.
            if (id() === wanted) setList(fetched)
        } catch {
            if (id() === wanted) setList(null)
        }
    }
    createEffect(
        on(id, () => {
            setList(undefined)
            void fetchList()
        }),
    )
    // The embed otherwise only ever fetches once, so edits made elsewhere (the
    // full Todo board, or another embed of the same list) wouldn't show up here
    // without the moment being resaved. Refetch when todoBus reports a change.
    createEffect(
        on(
            () => todoVersion(id()),
            (_v, prevV) => {
                if (prevV !== undefined) void fetchList()
            },
        ),
    )

    // Optimistic inline toggle: flip locally, patch, revert on failure.
    const toggle = async (itemId: string, next: boolean) => {
        const patch = (done: boolean) =>
            setList((l) => (l ? { ...l, items: l.items.map((i) => (i.id === itemId ? { ...i, done } : i)) } : l))
        patch(next)
        try {
            await api.updateTodoItem(itemId, { done: next })
            notifyTodoChanged(id())
        } catch {
            patch(!next)
        }
    }

    return { list, toggle }
}

// Progress meter over checkable rows. Presentational: the caller owns the state
// and the surrounding chrome, which is the whole reason this is not baked into
// TodoEmbed.
export const TodoChecklist: Component<{
    list: TodoList
    onToggle: (itemId: string, next: boolean) => void
}> = (props) => {
    const items = () => props.list.items || []
    const done = () => items().filter((i) => i.done).length
    const total = () => items().length

    // Nesting is one level (a subtask can't have subtasks), same as the board.
    const topLevel = () => items().filter((i) => !i.parent_id)
    const childrenOf = (parentId: string) => items().filter((i) => i.parent_id === parentId)

    // One checkable row, shared by a task and its subtasks so a subtask reads
    // and behaves exactly like its parent, only indented.
    const ItemRow: Component<{ item: TodoItem }> = (row) => (
        <button
            type="button"
            // Don't let a checkbox click bubble to the card's open handler.
            onClick={(e) => {
                e.stopPropagation()
                props.onToggle(row.item.id, !row.item.done)
            }}
            // Canvas nodes drag from anywhere on their body; a checkbox must
            // check rather than start a drag.
            onPointerDown={(e) => e.stopPropagation()}
            class="text-sub hover:text-main flex items-center gap-2 text-left text-sm transition-colors"
        >
            <span class="material-symbols-outlined text-base" classList={{ 'text-highlight-strongest': row.item.done }}>
                {row.item.done ? 'check_box' : 'check_box_outline_blank'}
            </span>
            <span classList={{ 'line-through opacity-60': row.item.done }}>{row.item.text}</span>
        </button>
    )

    return (
        <>
            <Show when={total() > 0}>
                <div class="bg-element mb-2 h-1.5 w-full shrink-0 overflow-hidden rounded-full">
                    <div
                        class="bg-highlight-strongest h-full rounded-full transition-all"
                        style={{ width: `${Math.round((done() / total()) * 100)}%` }}
                    />
                </div>
            </Show>
            <div class="flex flex-col gap-1">
                <For each={topLevel()}>
                    {(item) => (
                        <div class="flex flex-col gap-1">
                            <ItemRow item={item} />
                            {/* Indented behind a rule, the way the Todo board
                                draws the same relationship. Flat, a subtask was
                                indistinguishable from a task of its own and the
                                pairing was simply lost. */}
                            <Show when={childrenOf(item.id).length > 0}>
                                <div
                                    data-testid="todo-embed-subtasks"
                                    class="border-element-accent ml-2 flex flex-col gap-1 border-l pl-2.5"
                                >
                                    <For each={childrenOf(item.id)}>{(sub) => <ItemRow item={sub} />}</For>
                                </div>
                            </Show>
                        </div>
                    )}
                </For>
            </div>
        </>
    )
}

const TodoEmbed: Component<{ id: string; onOpen?: (id: string) => void }> = (props) => {
    const { list, toggle } = createTodoEmbed(() => props.id)
    return (
        <Show
            when={list()}
            fallback={
                <Show when={list() === null} fallback={<CardShell icon="checklist" label="Loading todo…" />}>
                    <UnavailableChip icon="checklist" label="Todo list unavailable" />
                </Show>
            }
        >
            {(l) => (
                <CardShell
                    icon="checklist"
                    label={l().title || 'Todo'}
                    onOpen={props.onOpen ? () => props.onOpen!(props.id) : undefined}
                >
                    <TodoChecklist list={l()} onToggle={(itemId, next) => void toggle(itemId, next)} />
                </CardShell>
            )}
        </Show>
    )
}

const CanvasEmbed: Component<{ id: string; onOpen?: (id: string) => void }> = (props) => {
    const [canvas, setCanvas] = createSignal<Canvas | null | undefined>(undefined)
    onMount(async () => {
        try {
            setCanvas((await api.getCanvas(props.id)) ?? null)
        } catch {
            setCanvas(null)
        }
    })
    return (
        <Show
            when={canvas()}
            fallback={
                <Show when={canvas() === null} fallback={<CardShell icon="dashboard" label="Loading canvas…" />}>
                    <UnavailableChip icon="dashboard" label="Canvas unavailable" />
                </Show>
            }
        >
            {(c) => (
                <CardShell
                    icon="dashboard"
                    label={c().title || 'Canvas'}
                    onOpen={props.onOpen ? () => props.onOpen!(props.id) : undefined}
                >
                    <p class="text-sub text-xs">
                        {c().nodes.length} node{c().nodes.length === 1 ? '' : 's'}
                    </p>
                    <Show when={prefs().canvasEmbedPreview}>
                        <div class="mt-2">
                            <CanvasThumbnail canvas={c()} />
                        </div>
                    </Show>
                </CardShell>
            )}
        </Show>
    )
}

// A project summary: completion meter in the project's accent, the overview
// flattened to an excerpt (never a nested render), and the open/done counts.
// Presentational, so the canvas can draw the same summary inside a node.
export const ProjectSummary: Component<{ project: Project }> = (props) => {
    const liveCards = () => (props.project.cards || []).filter((c) => !c.dismissed)
    const done = () => liveCards().filter((c) => c.done).length
    const pct = () => (liveCards().length === 0 ? 0 : Math.round((done() / liveCards().length) * 100))
    const milestones = () => (props.project.milestones || []).length
    return (
        <>
            <div class="mb-2 flex shrink-0 items-center gap-2">
                <div class="bg-element h-1.5 min-w-0 flex-1 overflow-hidden rounded-full">
                    <div
                        class="h-full rounded-full transition-all"
                        style={{
                            width: `${pct()}%`,
                            'background-color': props.project.accent || 'var(--color-highlight-strongest)',
                        }}
                    />
                </div>
                <span class="text-sub shrink-0 font-mono text-xs font-bold">{pct()}%</span>
            </div>
            <Show when={excerpt(props.project.overview || '', 220)}>
                <p class="text-sub line-clamp-3 text-sm">{excerpt(props.project.overview || '', 220)}</p>
            </Show>
            <p class="text-sub/70 mt-2 shrink-0 text-xs">
                {liveCards().filter((c) => !c.done).length} open · {done()} done · {milestones()} milestone
                {milestones() === 1 ? '' : 's'}
            </p>
        </>
    )
}

const ProjectEmbed: Component<{ id: string; onOpen?: (id: string) => void }> = (props) => {
    const [project, setProject] = createSignal<Project | null | undefined>(undefined)
    onMount(async () => {
        try {
            setProject((await api.getProject(props.id)) ?? null)
        } catch {
            setProject(null)
        }
    })
    return (
        <Show
            when={project()}
            fallback={
                <Show when={project() === null} fallback={<CardShell icon="space_dashboard" label="Loading project…" />}>
                    <UnavailableChip icon="space_dashboard" label="Project unavailable" />
                </Show>
            }
        >
            {(p) => (
                <CardShell
                    icon={p().icon || 'space_dashboard'}
                    label={p().title || 'Untitled project'}
                    onOpen={props.onOpen ? () => props.onOpen!(props.id) : undefined}
                >
                    <ProjectSummary project={p()} />
                </CardShell>
            )}
        </Show>
    )
}

// A document has no endpoint of its own: it arrives inside its project's
// payload (ADR-0020), and the token carries only the document id, so resolving
// one means looking through every project the reader can see. That is one
// request for the whole index rather than one per embed, and it is shared and
// short-lived for the same reason the picker's kind lists are: a body full of
// doc embeds should cost one fetch, and an edit made elsewhere should show up
// on the next read rather than the next reload.
const DOCUMENT_INDEX_TTL_MS = 60_000

type DocumentEntry = { project: Project; document: ProjectDocument }

let documentIndex: { at: number; entries: Promise<Map<string, DocumentEntry>> } | null = null

// The projects payload behind both readers of it: the document index resolves
// a doc token through it, and an agenda embed reads its deadlines off it. One
// request either way, and one for a body that holds both.
let projectsCache: { at: number; projects: Promise<Project[]> } | null = null

function projectsSnapshot(): Promise<Project[]> {
    if (projectsCache && Date.now() - projectsCache.at < DOCUMENT_INDEX_TTL_MS) return projectsCache.projects
    const projects = api
        .listProjects()
        .then((loaded) => loaded ?? [])
        .catch((err) => {
            projectsCache = null
            throw err
        })
    projectsCache = { at: Date.now(), projects }
    return projects
}

function projectDocumentIndex(): Promise<Map<string, DocumentEntry>> {
    if (documentIndex && Date.now() - documentIndex.at < DOCUMENT_INDEX_TTL_MS) return documentIndex.entries
    const entries = projectsSnapshot()
        .then((projects) => {
            const found = new Map<string, DocumentEntry>()
            for (const project of projects ?? []) {
                for (const document of project.documents ?? []) {
                    if (document.kind === 'document') found.set(document.id, { project, document })
                }
            }
            return found
        })
        .catch((err) => {
            // A failed fetch must not be cached, or one flaky request leaves
            // every doc embed on the page unavailable for a minute.
            documentIndex = null
            throw err
        })
    documentIndex = { at: Date.now(), entries }
    return entries
}

// Exported for the tab that edits documents: a rename or a delete there makes
// the index wrong, and the embeds elsewhere in the app should not keep drawing
// the old title until the TTL runs out.
export function clearProjectDocumentCache(): void {
    documentIndex = null
    projectsCache = null
}

const DocEmbed: Component<{ id: string; onOpen?: (id: string, projectId: string) => void }> = (props) => {
    const [entry, setEntry] = createSignal<DocumentEntry | null | undefined>(undefined)
    onMount(async () => {
        try {
            setEntry((await projectDocumentIndex()).get(props.id) ?? null)
        } catch {
            setEntry(null)
        }
    })
    return (
        <Show
            when={entry()}
            fallback={
                <Show when={entry() === null} fallback={<CardShell icon="article" label="Loading document…" />}>
                    <UnavailableChip icon="article" label="Document unavailable" />
                </Show>
            }
        >
            {(found) => (
                <CardShell
                    icon="article"
                    label={found().document.title || 'Untitled document'}
                    onOpen={props.onOpen ? () => props.onOpen!(props.id, found().project.id) : undefined}
                >
                    <Show
                        when={excerpt(found().document.body || '', 220)}
                        fallback={<p class="text-sub/60 text-sm italic">Empty document.</p>}
                    >
                        <p class="text-sub line-clamp-3 text-sm">{excerpt(found().document.body || '', 220)}</p>
                    </Show>
                    <p class="text-sub/70 mt-2 text-xs">in {found().project.title || 'Untitled project'}</p>
                </CardShell>
            )}
        </Show>
    )
}
