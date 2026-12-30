import { createSignal } from 'solid-js'
import { fireEvent, render, screen } from '@solidjs/testing-library'
import { describe, expect, it, vi } from 'vitest'
import type { Connection } from '../canvasGeometry'
import { ConnectionEditor } from './CanvasTools'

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
