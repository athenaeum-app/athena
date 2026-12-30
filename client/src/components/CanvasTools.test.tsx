import { createSignal } from 'solid-js'
import { fireEvent, render, screen } from '@solidjs/testing-library'
import { describe, expect, it, vi } from 'vitest'
import type { Connection } from '../canvasGeometry'
import type { CanvasNode } from '../api'
import { ConnectionEditor, FrameEditor } from './CanvasTools'

describe('Canvas connection editor', () => {
    it('renders the draft immediately and only saves on submit', () => {
        const save = vi.fn()
        const original: Connection = { label: '', color: '#8392a5', dashed: false, arrow: 'forward' }
        const [draft, setDraft] = createSignal(original)
        render(() => <ConnectionEditor connection={draft()} onChange={setDraft} onSave={save} onRemove={vi.fn()} onClose={vi.fn()} />)

        const preview = screen.getByRole('img', { name: 'Connection preview' })
        const line = preview.querySelector('line')
        fireEvent.input(screen.getByPlaceholderText('How are these connected?'), { target: { value: 'depends on' } })
        fireEvent.input(screen.getByLabelText('Line colour'), { target: { value: '#2144aa' } })
        fireEvent.change(screen.getByLabelText('Arrow'), { target: { value: 'reverse' } })
        fireEvent.click(screen.getByLabelText('Dashed'))
        expect(preview.querySelector('text')).toHaveTextContent('depends on')
        expect(line).toHaveAttribute('stroke', '#2144aa')
        expect(line).toHaveAttribute('stroke-dasharray', '7 4')
        expect(line).toHaveAttribute('marker-start', 'url(#canvas-arrow)')
        expect(line).not.toHaveAttribute('marker-end')
        expect(original.label).toBe('')
        expect(save).not.toHaveBeenCalled()
        fireEvent.click(screen.getByRole('button', { name: 'Save' }))
        expect(save).toHaveBeenCalledWith({ label: 'depends on', color: '#2144aa', dashed: true, arrow: 'reverse' })
    })
})

describe('Frame editor', () => {
    const node = (id: string): CanvasNode => ({
        id, canvas_id: 'canvas', kind: 'sticky', content: id, x: 0, y: 0,
        w: 200, h: 100, z_order: 0, created_at: '', updated_at: '',
    })

    it('keeps existing selections while finding and adding nodes', () => {
        const submit = vi.fn()
        render(() => <FrameEditor nodes={[node('Idea'), node('Plan')]} selection={['Idea']} onFrame={submit} onClose={vi.fn()} />)
        const group = screen.getByRole('button', { name: 'Group' })
        expect(group).toBeDisabled()
        expect(screen.getByLabelText('Idea')).toBeChecked()
        fireEvent.input(screen.getByLabelText('Frame name'), { target: { value: ' Draft ' } })
        fireEvent.input(screen.getByLabelText('Find nodes'), { target: { value: 'plan' } })
        expect(screen.queryByLabelText('Idea')).toBeNull()
        fireEvent.click(screen.getByLabelText('Plan'))
        expect(screen.getByText('2 selected')).toBeVisible()
        fireEvent.click(group)
        expect(submit).toHaveBeenCalledWith('Draft', ['Idea', 'Plan'])
    })

    it('allows removing the group without having to enter another name', () => {
        const submit = vi.fn()
        const member = { ...node('Idea'), style: JSON.stringify({ frame: { id: '1', name: 'Draft' } }) }
        render(() => <FrameEditor nodes={[member]} selection={['Idea']} onFrame={submit} onClose={vi.fn()} />)
        fireEvent.click(screen.getByRole('button', { name: 'Ungroup' }))
        expect(submit).toHaveBeenCalledWith('', ['Idea'])
    })
})
