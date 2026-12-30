import { For, createEffect, createMemo, createSignal, onCleanup, type Component, type JSX } from 'solid-js'
import type { Moment } from '../api'

interface MomentSwiperProps {
    moments: Moment[]
    hasMore: boolean
    onLoadMore: () => void
    onOpenMoment?: (id: string) => void
    // Press-and-hold the active card (no drag) → secondary actions.
    onLongPress?: (moment: Moment) => void
    // Renders one moment's card content; MomentSwiper only owns the
    // carousel mechanics, not card styling (that stays Feed's MomentCard,
    // shared with the desktop list so the two never drift apart).
    card: (moment: Moment) => JSX.Element
}

// Mobile replacement for the moments list (§ mobile card swipe): one moment
// fills most of the screen, neighbouring cards peek in at the edges, and a
// horizontal drag/swipe moves between them. Vertical drags are left
// completely alone. Direction is locked on the first move, so a vertical
// drag never gets claimed here and always falls through to the page's
// single mobile scroll surface (see App.tsx).
export const MomentSwiper: Component<MomentSwiperProps> = (props) => {
    const [index, setIndex] = createSignal(0)
    let stageRef: HTMLDivElement | undefined
    let trackRef: HTMLDivElement | undefined
    let requestedMoreAt = -1

    const clampIndex = (i: number) => Math.max(0, Math.min(props.moments.length - 1, i))
    // Two neighbours each way cover the one-card transition and the next
    // peek. Keeping their absolute positions lets the same elements glide
    // across a window boundary without rebuilding their Markdown.
    const first = () => Math.max(0, index() - 2)
    const windowed = createMemo(() => props.moments.slice(first(), index() + 3))

    const layout = (dragPx = 0, animate = true) => {
        const track = trackRef
        if (!track) return
        track.style.transition = animate ? 'transform .28s cubic-bezier(.2,.8,.2,1)' : 'none'
        track.style.transform = `translateX(calc(${-100 * index()}% + ${dragPx}px))`
    }

    createEffect(() => {
        const next = clampIndex(index())
        if (next !== index()) setIndex(next)
        if (!dragging) layout()
    })

    let startX = 0
    let startY = 0
    let dx = 0
    let dragging = false
    let locked: 'x' | 'y' | null = null
    let interactiveStart = false
    // Long-press: fires only for a stationary hold (no direction lock, no move).
    let lpTimer: number | undefined
    let lpFired = false
    const clearLongPress = () => {
        if (lpTimer !== undefined) {
            clearTimeout(lpTimer)
            lpTimer = undefined
        }
    }
    onCleanup(clearLongPress)

    const isInteractive = (el: HTMLElement | null) =>
        !!el?.closest('button, a, input, textarea, select, i.material-symbols-outlined')

    const onPointerDown = (e: PointerEvent) => {
        interactiveStart = isInteractive(e.target as HTMLElement)
        if (interactiveStart) return // let pin/edit/delete/links behave natively
        // A mouse drag over the card's own text is the browser's default text
        // selection gesture, which fires independently of anything below and
        // does not care that this became a swipe. select-none on the stage
        // stops the visual selection; this stops the browser from starting
        // that gesture at all, which is what a mouse-drag desktop user hits
        // when the layout drops to the mobile swiper at a narrow viewport.
        e.preventDefault()
        startX = e.clientX
        startY = e.clientY
        dx = 0
        dragging = true
        locked = null
        lpFired = false
        stageRef?.setPointerCapture(e.pointerId)
        clearLongPress()
        lpTimer = window.setTimeout(() => {
            lpTimer = undefined
            // Still an undecided, in-progress press → treat as a long press.
            if (locked === null && dragging) {
                lpFired = true
                dragging = false
                layout(0, true)
                const moment = props.moments[index()]
                if (moment) props.onLongPress?.(moment)
            }
        }, 450)
    }
    const onPointerMove = (e: PointerEvent) => {
        if (!dragging) return
        const ddx = e.clientX - startX
        const ddy = e.clientY - startY
        if (locked === null && (Math.abs(ddx) > 6 || Math.abs(ddy) > 6)) {
            locked = Math.abs(ddx) > Math.abs(ddy) ? 'x' : 'y'
            clearLongPress() // any real movement cancels the pending long press
        }
        if (locked === 'x') {
            dx = ddx
            layout(dx, false)
        }
        // locked === 'y' (or still undecided): don't touch the track. A
        // A vertical drag here just scrolls the page, same as anywhere else.
    }
    const maybeLoadMore = () => {
        if (props.hasMore && index() >= props.moments.length - 2 && requestedMoreAt !== props.moments.length) {
            requestedMoreAt = props.moments.length
            props.onLoadMore()
        }
    }
    const endDrag = (e: PointerEvent) => {
        clearLongPress()
        if (interactiveStart) {
            interactiveStart = false
            return
        }
        // A long press already fired for this gesture. Swallow the release so it
        // doesn't also open the reader.
        if (lpFired) {
            lpFired = false
            return
        }
        if (!dragging) return
        dragging = false
        if (locked === 'x') {
            const threshold = 60
            const next = clampIndex(index() + (dx < -threshold ? 1 : dx > threshold ? -1 : 0))
            if (next === index()) layout()
            else setIndex(next)
        } else if (locked === null && e.type === 'pointerup') {
            // A tap, not a drag, and not on an interactive control. Open
            // the active moment's full-text reader.
            const moment = props.moments[index()]
            if (moment) props.onOpenMoment?.(moment.id)
        } else {
            layout(0, true)
        }
        maybeLoadMore()
    }

    return (
        <div class="flex h-full min-h-0 w-full flex-1 flex-col gap-2">
            <div class="text-sub self-end rounded-full bg-black/40 px-2.5 py-1 text-xs font-bold">
                {index() + 1} / {props.moments.length}
            </div>
            <div
                ref={stageRef}
                class="relative min-h-0 flex-1 touch-pan-y select-none overflow-hidden"
                onPointerDown={onPointerDown}
                onPointerMove={onPointerMove}
                onPointerUp={endDrag}
                onPointerCancel={endDrag}
            >
                <div ref={trackRef} class="absolute left-[7%] top-0 h-full w-[86%] will-change-transform">
                    <For each={windowed()}>
                        {(moment, i) => (
                            <div
                                style={{ left: `${(first() + i()) * 100}%` }}
                                class="absolute top-0 flex h-full w-full items-stretch px-1.5 transition-[opacity,transform] duration-150"
                                classList={{ 'opacity-100': first() + i() === index(), 'scale-[.94] opacity-50': first() + i() !== index() }}
                            >
                                <div class="relative max-h-full w-full overflow-hidden rounded-xl">
                                    {props.card(moment)}
                                    {/* Fade hints there's more below, cut off by the fixed card height. */}
                                    <div class="from-element pointer-events-none absolute inset-x-0 bottom-0 h-14 bg-gradient-to-t to-transparent" />
                                </div>
                            </div>
                        )}
                    </For>
                </div>
            </div>
            <div class="text-sub text-center text-xs opacity-60">← swipe · tap a card to read →</div>
        </div>
    )
}
