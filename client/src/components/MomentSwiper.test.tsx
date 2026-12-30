import { expect, it, vi } from 'vitest'
import { render } from '@solidjs/testing-library'
import { createSignal } from 'solid-js'
import type { Moment } from '../api'
import { MomentSwiper } from './MomentSwiper'

it('retains adjacent cards, mounts one new preview per swipe and clamps on deletion', () => {
    const [moments, setMoments] = createSignal(Array.from({ length: 500 }, (_, i) => ({ id: String(i) } as Moment)))
    const card = vi.fn((moment: Moment) => <span>{moment.id}</span>)
    const { container, getByText } = render(() =>
        <MomentSwiper moments={moments()} hasMore={false} onLoadMore={vi.fn()} card={card} />,
    )
    const stage = container.querySelector<HTMLDivElement>('.touch-pan-y')!
    stage.setPointerCapture = vi.fn()
    expect(card).toHaveBeenCalledTimes(3)
    const adjacent = getByText('2')
    for (let i = 0; i < 4; i++) {
        stage.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, clientX: 220 }))
        stage.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: 30 }))
        stage.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, clientX: 30 }))
    }
    expect(card).toHaveBeenCalledTimes(7)
    expect(getByText('2')).toBe(adjacent)
    expect(stage.querySelectorAll('span')).toHaveLength(5)
    setMoments(moments().slice(0, 3))
    expect(getByText('3 / 3')).toBeTruthy()
    expect(getByText('2')).toBe(adjacent)
})
