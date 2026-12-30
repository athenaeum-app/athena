import { afterEach, describe, expect, it, vi } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@solidjs/testing-library'
import { api, APIError, type Canvas } from '../api'
import { CanvasRecovery } from './CanvasRecovery'

const timestamp = '2026-12-28T13:00:00Z'
const backup = { name: 'before.db', size_bytes: 256, created_at: timestamp }
const canvas: Canvas = { id: 'research', title: 'Research', created_at: timestamp, updated_at: timestamp, nodes: [], edges: [] }
const entry = { ...canvas, node_count: 0, edge_count: 0, audit_id: 17, deleted_at: timestamp }

function openRecovery() {
    const restored = vi.fn()
    vi.spyOn(api, 'listBackups').mockResolvedValue([backup])
    vi.spyOn(api, 'listDeletedCanvases').mockResolvedValue([entry])
    vi.spyOn(api, 'previewDeletedCanvas').mockResolvedValue(canvas)
    vi.spyOn(api, 'restoreCanvas').mockResolvedValue(canvas)
    render(() => <CanvasRecovery onClose={vi.fn()} onRestored={restored} />)
    return restored
}

afterEach(() => vi.restoreAllMocks())

describe('Selective Canvas recovery', () => {
    it('does not write until confirmed and handles a conflicting restore', async () => {
        const restored = openRecovery()
        vi.mocked(api.restoreCanvas).mockRejectedValueOnce(new APIError(409, 'already restored'))
        fireEvent.click(await screen.findByText('Research'))
        expect(await screen.findByText('This Canvas is empty.')).toBeVisible()
        expect(api.previewDeletedCanvas).toHaveBeenCalledWith({ id: canvas.id, audit_id: 17 })
        expect(api.restoreCanvas).not.toHaveBeenCalled()
        const confirm = screen.getByRole('button', { name: 'Restore this Canvas' })
        fireEvent.click(confirm)
        expect(await screen.findByRole('alert')).toHaveTextContent('Nothing was overwritten.')
        expect(confirm).toBeDisabled()
        expect(restored).not.toHaveBeenCalled()
    })

    it('previews and restores the same ID from the chosen backup', async () => {
        const restored = openRecovery()
        await screen.findByText('Research')
        fireEvent.change(screen.getByLabelText('Recovery source'), { target: { value: backup.name } })
        await waitFor(() => expect(api.listDeletedCanvases).toHaveBeenCalledWith(backup.name))
        fireEvent.click(await screen.findByText('Research'))
        await screen.findByText('This Canvas is empty.')
        const source = { id: canvas.id, backup: backup.name }
        expect(api.previewDeletedCanvas).toHaveBeenCalledWith(source)
        fireEvent.click(screen.getByRole('button', { name: 'Restore this Canvas' }))
        await waitFor(() => expect(restored).toHaveBeenCalledWith(canvas))
        expect(api.restoreCanvas).toHaveBeenCalledWith(source)
    })
})
