// Clients skipping 2.37.0 still need the cleanup notice in the patch.
const assetCleanupNotes = [
    'Athena now removes unused assets after a 7-day grace period. In Settings > Server, admins can change the delay, see how much space is reclaimable and run cleanup early. Manual cleanup respects the grace period.',
    'To protect assets in unpublished moments, each device syncs a random device identifier and linked asset IDs. Draft text stays on that device.',
]

// What changed in this build, shown once after the client replaces itself.
//
// watchForNewBuild() in staleClient.ts reloads the page out from under whoever
// is using it when the server moves to a new build. That is the right thing to
// do and it looks like a crash, so this is the explanation the reload owes them.
//
// Entries are written by hand and are optional: a version that is not listed
// here shows nothing at all, so a release with nothing worth saying costs
// nothing. AGENTS.md covers who writes an entry and who approves the wording.
// Keep notes short and conversational. Readers want to know what they can
// do and what changed for them. Leave technical details in the commit history.
export const RELEASE_NOTES: Record<string, string[]> = {
    '2.40.2': [
        'Connections, Details and Delete now line up beside the first line of each Task and subtask. The delete button stays visible without hovering.',
    ],
    '2.40.1': [
        'Rename Tags everywhere, filter across your whole library, and use Select to edit Tags on multiple Moments with Undo.',
        'Open a Moment with the expand button, follow Connections, or send a selection to Canvas. Group nodes in Frames, preview connection edits and export your Canvas.',
        'The Feed loads faster and Chat shows outgoing messages immediately. Settings > Server marks Experimental unavailable when it has nothing new to try.',
    ],
    '2.39.1': [
        'Admins on servers with channel controls enabled can now switch between Stable and Experimental in Settings > Server. Switching keeps your library. You can also roll back the software or restore a saved recovery point.',
        'Changing a Moment’s Archive now moves it when you save.',
    ],
    '2.39.0': [
        'Catch up on Reddit, Reels, and TikTok right in Athena. Link previews got their thumbnails and details back, too.',
        'Chat keeps your spot as you scroll. Jump back to any message, then tap Jump to latest when you’re done.',
    ],
    '2.38.0': ['Play YouTube videos, watch or listen to linked media, and read public X (Twitter) posts directly in link previews. You can still open the original link.'],
    '2.37.4': ['Daily task lists are now called routine lists, since they can run every day or on a selected weekday.'],
    '2.37.3': ['Fixed garbled placeholder text in the To-Do Board.'],
    '2.37.2': ['Daily task lists can now be scheduled for a specific weekday, while existing lists continue to appear every day.'],
    '2.8.0': ['The app now displays release notes when updated.'],
    '2.8.1': ['Security update for the desktop app.'],
    '2.9.0': [
        'Tag suggestions now rank by the archive you are writing into.',
        'Sending while a file is still uploading no longer loses the attachment.',
    ],
    '2.10.0': [
        'Link previews can now be shown where the link is, instead of stacked at the end. Turn it on in Settings.',
    ],
    '2.10.1': [
        'Clicking outside an enlarged image now closes it.',
        'Dragging a card on a narrow window no longer selects its text instead of swiping.',
    ],
    '2.11.0': ['Past release notes can now be read any time in Settings, under About.'],
    '2.12.0': [
        "A server that can't be reached now says so and reconnects on its own, instead of showing a login form that couldn't work.",
        'Losing the connection mid-session shows a banner and leaves your writing untouched.',
    ],
    '2.12.1': ['The Settings tabs no longer scroll sideways; the panel widens to fit them.'],
    '2.12.2': ['The Settings panel now widens far enough for its tabs at any UI scale, not just the default one.'],
    '2.12.3': ['Reaching for a scrollbar in chat no longer opens the message menu over the page.'],
    '2.13.0': [
        'Uploaded videos can now sit several to a row instead of one full-width player each. Set it in Settings.',
        "An attachment's file name no longer collapses to a column of single letters in a narrow panel.",
    ],
    '2.14.0': [
        'A canvas reference now opens that board, framed on its contents.',
        'Canvas references can show a small map of the board. Turn it on in Settings.',
        'Moment references can render in full instead of a line of plain text, up to a height you set.',
        'Chat history now loads on iPhones running iOS 16.3 or older.',
    ],
    '2.14.1': ['Smaller markdown headings are no longer near-black; every level now takes the theme colour.'],
    '2.15.0': [
        'Editing a moment now uses the whole window instead of a small box with empty space under it.',
        'The composer grows as you write, up to a limit, rather than staying at a fixed height.',
    ],
    '2.15.1': ['A moment with many tags no longer squeezes the writing area; the tag strip scrolls instead.'],
    '2.15.2': ['Fixed the moment text drawing over the tag field when editing with the tag list open.'],
    '2.15.3': ["A to-do list's buttons no longer spill over the list beside it."],
    '2.16.0': [
        'New Projects module: long-running efforts with an overview document, a milestone board, and a graveyard that keeps every dismissed card.',
        'Projects can be embedded anywhere as live summary cards, and their documents use the same editor as moments.',
        "The login page's bookshelf now drifts behind the main app and Projects. Each can be turned off in Settings.",
        'Horizontal scrollbars now match the theme instead of the browser default.',
        'Royal Blue buttons no longer wash out their labels.',
    ],
    '2.16.1': [
        'Projects is now reachable on phones, under More, and its screens fit a narrow window.',
        'Starting a project is now a card in the grid rather than a button in the bar.',
        'The Projects bar no longer ignores clicks in the desktop app.',
    ],
    '2.17.0': [
        'Projects can open as a large window over your library instead of filling the screen. Turn it on in Settings.',
        'Escape now closes Projects in the desktop app.',
        'Leaving Projects is now a back arrow on the left, matching the way a project returns to the list.',
    ],
    '2.17.1': [
        'Projects now opens as a window over your library by default. Turn it off in Settings to have it fill the screen.',
    ],
    '2.18.0': [
        'Clicking a tag on a moment now filters by it, the same as clicking it in the tag bar. Turn it off in Settings.',
        'The desktop layout no longer wastes a strip of height, so it fits a browser window without scrolling.',
    ],
    '2.18.1': [
        'The composer now reopens on the archive you last chose, instead of resetting after every moment.',
    ],
    '2.18.2': [
        'The archive you pick in the composer now sticks after you post, whichever archive you happen to be reading.',
    ],
    '2.18.3': [
        'Posting a moment no longer rebuilds the composer, so the archive you picked stays picked for the next one.',
    ],
    '2.18.4': [
        'The archive dropdown no longer jumps back to the first archive a moment after you post, or when the app refreshes its archive list.',
    ],
    '2.18.5': [
        'Dragging inside a dialog and letting go outside it no longer closes the dialog. Projects was the worst offender.',
        'Escape now closes one layer at a time, so dismissing a card no longer shuts the module behind it.',
    ],
    '2.19.0': [
        'The to-do board, project cards and the canvas now open wider, and the canvas much wider.',
        'New Modals settings tab: set how wide each module window is allowed to grow.',
        'General and Appearance no longer overlap. Anything visual is now under Appearance; General keeps behaviour, time format and reset.',
        'Settings tabs with a lot of scrolling now have a contents list down the side that follows where you are.',
    ],
    '2.20.0': [
        'Canvas text nodes are now written the way a moment is: markdown, images, and live to-do, canvas, moment and project embeds, up to 4000 characters.',
        'A new text node picks a background colour for itself, and its text stays readable on whichever colour it gets.',
        'A moment reference on a canvas now shows the moment itself, clipped to the size you drag the node to.',
        'A to-do reference on a canvas is now checkable in place, instead of a progress bar you could only look at.',
        'Canvases can now hold references to projects and to other canvases.',
        'Opening Projects no longer washes the shelf texture over the whole screen, which made the panels behind it look transparent.',
    ],
    '2.20.1': [
        'The admin user list now shows the roles each person holds, and Edit Roles opens on them. It used to open empty, so saving handed the user back the default role and nothing else.',
        'Canvas connectors can now be dragged from any node. On note, image, link and reference cards the dots to drag from were being clipped away, and the attempt panned the board instead.',
        'With snap-to-grid on, resizing a canvas node now snaps its edge to the grid as you drag, the way moving one already did.',
    ],
    '2.21.1': [
        'A line break you typed is now a line break when it renders. A single newline is a space in Markdown, so anything written across several lines came back as one paragraph. This affects moments, chat, project documents and canvas notes alike.',
        'With snap-to-grid on, a new button beside it brings every node on the board onto the grid at once, for a board arranged before the setting was turned on.',
    ],
    '2.22.0': [
        'A card on a project board now shows the first lines of its note, so a column can be read without opening every card.',
        'Prefer it tidier? Settings can swap that preview for a plain "Contains notes" in the card corner.',
    ],
    '2.23.0': [
        'Projects now have Documents: folders of long-form writing that live with the project, each with an outline, a word count, saved versions you can restore, and comments pinned to a paragraph.',
        'Typing [[ in any composer now searches everything you can point at in one list: moments, to-do lists, canvases, projects and documents. Start it [[doc: or [[todo: to narrow the search to one kind.',
        'Text can now be highlighted with ==marks==, underlined with ++plus signs++, and coloured with [text]{color=blue}. Two hyphens between words become a long dash.',
        'Searching for a word with an apostrophe in it no longer fails.',
        'An embed written inside a code block now stays as you typed it instead of turning into a card.',
    ],
    '2.23.1': [
        'A moment brought over from the old server now shows as a card when you reference it, instead of its raw id.',
    ],
    '2.24.0': [
        'Chat can be searched from a box beside its title, over the whole history rather than the part on screen. Ctrl+F opens it while chat is in front, and a result takes you to the message in its conversation.',
        'The Tasks agenda now also lists project cards and milestones that have a due date, so one screen answers what is due.',
        'Projects opens on a new Overview: everything due soonest across every project, portfolio-wide counts, combined momentum, and which projects are overdue or have stopped moving. The grid of projects is now the Catalog tab.',
        'The chat preview in the menu no longer lags a few seconds behind the conversation itself.',
    ],
    '2.24.1': [
        "The Projects overview is laid out the way a project's own overview is, and a due date on either agenda now opens the board the card or milestone lives on rather than the project brief.",
    ],
    '2.25.0': [
        'The Projects overview lays its deadlines along a timeline of days, a column each, so a busy week looks busy and a quiet one looks quiet. The button on the card turns it from across to down, and Settings > Modals > Projects turns it back into a plain grouped list.',
        'The overview is set a size larger throughout, and its agenda now has the full width of the panel.',
    ],
    '2.26.0': [
        'A deadline on the Projects overview can be dragged from one day to another to change its due date, with a mouse. A touch screen still sets dates on the card itself.',
        'Cards and milestones with no date now sit in a tray under the timeline: drag one onto a day to date it, or drag a dated one back to take its date off.',
    ],
    '2.26.1': [
        'The Projects overview fits the window now: the agenda scrolls inside its own box instead of pushing the rest of the screen below the fold.',
        'Dragging on the timeline no longer widens every empty day. Only the day under the pointer opens, and the run scrolls by itself when you hold near either end.',
    ],
    '2.26.2': [
        'The Projects overview scrolls again, with room for each part: unscheduled work is a card of its own under the timeline, and the panels below it are large enough to read. The agenda no longer shows a scrollbar that scrolls nothing.',
    ],
    '2.27.0': [
        'The Projects overview carries more below the agenda, and at a size worth reading: every project on a line in the order they come due, the open work split by priority, the milestone each project is working towards, the labels across it all, a taller momentum chart, and longer lists of what needs attention and what was finished.',
    ],
    '2.28.0': [
        'A project document is now written by clicking its text. Draft types, Final reads, and the Edit button is gone; Escape or a click outside the text finishes.',
        'The outline no longer scrolls the whole Projects panel out of sight; it moves the document.',
        'The bookcase no longer shows through the text of an open document.',
        'The buttons along a document header now line up with the controls beside them.',
    ],
    '2.29.0': [
        'Your agenda can now be embedded anywhere you write: type [[agenda to drop in everything due, or just the tasks, or just the project work. It stays live, and to-do items can be ticked off from inside it.',
        'In a draft document, clicking anywhere outside the text now finishes the writing, not just outside the column.',
    ],
    '2.30.0': [
        'The Projects overview has a calendar view: a month at a time, every day a drop target, so work due further out than a fortnight can be dated by dragging it at last. While dragging, hold against either side of the grid to change month.',
        'Clicking a card on the overview now opens the card itself, rather than the board it sits on.',
        'Cards can be ticked off from the overview, wherever it lists them.',
        'The unscheduled pile can be sorted by project, by priority or by name.',
        'A milestone no longer reads as just another card on the agenda: it has a surface of its own, its name in the project colour, and a meter for the work inside it.',
    ],
    '2.31.0': [
        'A single task can now be referenced anywhere, not just the list holding it: type [[ and its text. A project card works the same way.',
        'A referenced task or card can be ticked off where it is read, and stays on the page once it is done.',
    ],
    '2.32.0': [
        'A chat search result can be copied, whether or not it is close enough to jump to.',
        'Copying now works on a server reached over plain http, where the browser withholds the clipboard.',
    ],
    '2.33.0': [
        'The Tasks module has a planner: the same days, month and drag-onto-a-day the Projects overview uses, so a task that belongs to no project can finally be scheduled.',
        'It shows everything due, your tasks only, or project work only, and remembers which.',
        'A to-do list now reads as the thing holding its tasks on a day several of them fall on, with a meter for how far through it you are.',
    ],
    '2.34.0': [
        'Repeated wrong passwords are now refused for a while instead of being answered forever, and the refusal says when to try again.',
        'An uploaded file that is not an image, a video, a sound or a PDF now downloads instead of opening in the page.',
    ],
    '2.35.0': [
        'Replying in chat now points at the message you are answering instead of copying it into your own.',
        'A reply shows a line naming that message, which leads back to it and follows any edit to it.',
    ],
    '2.35.1': [
        'Every attachment can now be downloaded: the button on a file saves it to disk, and an image carries its own download button right where it appears.',
    ],
    '2.36.0': [
        'Chat now marks the start of each day with a divider, and repeats the author and time whenever the clock minute changes.',
        'Messages from an earlier day show their date beside the time.',
    ],
    '2.36.1': [
        'Daily list tasks now appear under Today in the planner, with a progress meter when a list has two or more items.',
    ],
    '2.36.2': [
        'Videos and files now appear where you placed them. Videos Per Row groups consecutive clips.',
        'Images wrap to fit the moment using Cards Per Row.',
        'A line of three dashes now separates paragraphs without turning the text above it into a heading.',
    ],
    '2.36.3': ['Fixed bug breaking layout in documents inside Projects'],
    '2.37.0': assetCleanupNotes,
    '2.37.1': assetCleanupNotes,
}

// Which build this browser last ran. localStorage rather than sessionStorage:
// the whole point is surviving the reload, and the desktop shell's content
// reload only promises cookies and localStorage come back (staleClient.ts).
const LAST_SEEN_KEY = 'athena-last-seen-version'

// Exported for its own sake: the decision is worth testing apart from storage
// and from the build's real version.
//
// Nothing stored means a browser that has never run Athena, and greeting a
// first-time user with the changelog for a release they were not here for is
// noise. That case shows nothing and only records where it started.
export function notesFor(
    current: string,
    lastSeen: string | null,
    notes: Record<string, string[]> = RELEASE_NOTES,
): string[] | null {
    if (!lastSeen || lastSeen === current) return null
    return notes[current] ?? null
}

function readLastSeen(): string | null {
    try {
        return localStorage.getItem(LAST_SEEN_KEY)
    } catch {
        return null
    }
}

// Called on every boot, including the ones that show nothing. A browser that
// skipped several versions would otherwise keep reporting the release it last
// displayed rather than the one it is running.
export function markVersionSeen(): void {
    try {
        localStorage.setItem(LAST_SEEN_KEY, __APP_VERSION__)
    } catch {
        // Private mode with storage disabled. With no "last seen" to compare
        // against, the notice never fires, which beats firing on every load.
    }
}

// The notes owed to whoever is looking at this page, if any. Must be read
// before markVersionSeen() overwrites the value it depends on.
export function pendingNotes(): string[] | null {
    return notesFor(__APP_VERSION__, readLastSeen())
}

// The running build's notes for a surface that shows them on demand rather than
// once, so dismissing the notice does not throw them away.
export function currentNotes(): string[] | null {
    return RELEASE_NOTES[__APP_VERSION__] ?? null
}

// Order two versions by their numeric parts. Sorting these as plain strings
// gets it backwards the moment a component reaches double digits: "2.9.0" sorts
// above "2.10.0" because "9" > "1" character by character.
export function compareVersions(a: string, b: string): number {
    const parts = (v: string) => v.split('.').map((n) => parseInt(n, 10) || 0)
    const [pa, pb] = [parts(a), parts(b)]
    for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
        const diff = (pa[i] ?? 0) - (pb[i] ?? 0)
        if (diff !== 0) return diff
    }
    return 0
}

// Every release older than the one running, newest first, for a history view.
//
// Strictly older, so the running version is not repeated under a heading that
// says "earlier". That also does the right thing for a build with no entry of
// its own: its predecessor is simply the first row, which is the last thing
// anyone was actually told about.
export function releaseHistory(
    current: string = __APP_VERSION__,
    notes: Record<string, string[]> = RELEASE_NOTES,
): { version: string; notes: string[] }[] {
    return Object.keys(notes)
        .filter((version) => compareVersions(version, current) < 0)
        .sort((a, b) => compareVersions(b, a))
        .map((version) => ({ version, notes: notes[version] }))
}
