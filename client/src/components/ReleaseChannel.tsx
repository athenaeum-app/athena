import { createSignal, Show, type Component } from 'solid-js'
import { useQuery } from '@tanstack/solid-query'
import { api, type ReleaseAction } from '../api'
import { useAuth } from '../auth'
import { formatDateTime } from '../format'
import { useUI } from '../ui'

function useChannel(settings = false) {
    const auth = useAuth()
    return useQuery(() => ({
        // Recovery details must never survive a switch to a less privileged user.
        queryKey: ['release-channel', auth.user()?.id, auth.user()?.permissions],
        queryFn: api.getReleaseChannel,
        refetchInterval: settings ? 5000 : 60_000,
        refetchOnMount: 'always' as const,
        enabled: !!auth.user(),
    }))
}

export const ChannelBadge: Component = () => {
    const status = useChannel()
    return (
        <Show when={status.data?.channel === 'experimental'}>
            <span class="rounded bg-amber-200 px-1.5 py-1 text-[10px] font-bold tracking-wide text-amber-950 uppercase">
                Experimental
            </span>
        </Show>
    )
}

export const ChannelSettings: Component = () => {
    const ui = useUI()
    const status = useChannel(true)
    const [pending, setPending] = createSignal(false)
    const busy = () => pending() || status.data?.busy || status.isError
    const unavailable = () => status.data?.channel === 'stable' && !status.data.experimentalAvailable
    const change = async (action: ReleaseAction) => {
        const current = status.data
        if (!current?.online || busy() || (action === 'experimental' && unavailable())) return
        const recoveryAt = action === 'recover' ? current.recoveryAt : undefined
        const channel = action === 'experimental' ? 'Experimental' : 'Stable'
        const title = action === 'recover' ? 'Restore the entire library?'
            : action === 'rollback' ? 'Roll back to the last Stable build?'
            : action === current.channel ? `Resume ${channel} updates?` : `Switch everyone to ${channel}?`
        const details = recoveryAt
            ? `The database, uploads and settings will revert to ${formatDateTime(recoveryAt)}. Everyone will lose changes made since then in the active library. An emergency copy will be kept on the host.`
            : action === 'rollback'
              ? 'Athena will keep current data and return to the previous Stable build if compatible. Automatic updates will pause.'
              : `Everyone will use the same library and receive future ${channel} builds automatically.`
        setPending(true)
        try {
            if (!await ui.confirm({
                title,
                message: `${details} This may restart the server. Save any open edits first.`,
                confirmLabel: action === 'recover' ? 'Restore library' : action === 'rollback' ? 'Roll back' : `Use ${channel}`,
                confirmText: action === 'recover' ? 'restore' : undefined,
                danger: action === 'recover',
            })) return
            await api.changeReleaseChannel(action, recoveryAt)
            ui.toast('Request queued. The server may briefly disconnect.', 'success')
        } catch (error) {
            ui.toast(error instanceof Error ? error.message : 'Could not queue the change.', 'error')
        } finally {
            await status.refetch()
            setPending(false)
        }
    }
    const button = 'rounded-md border border-element-accent px-3 py-2 text-xs font-bold hover:cursor-pointer hover:bg-element-accent disabled:opacity-50 disabled:cursor-default'
    return (
        <section aria-label="Release channel" class="text-main border-element-accent space-y-3 border-b pb-5">
            <div class="flex flex-wrap items-baseline justify-between gap-2">
                <h3 class="font-serif text-base font-semibold">Release channel</h3>
                <Show when={status.data}>
                    {(current) => (
                        <span class="text-xs font-bold">
                            {current().channel === 'experimental' ? 'Experimental' : 'Stable'} {current().version}
                        </span>
                    )}
                </Show>
            </div>
            <Show when={!status.isError} fallback={<p class="text-sub text-sm" role="status">Checking the server connection...</p>}>
                <Show when={status.data} fallback={<p class="text-sub text-sm">Checking channel...</p>}>
                    {(current) => (
                        <Show when={current().online} fallback={
                            <p class="text-sub text-sm">{current().configured
                                ? 'The release manager is offline. Check the host before changing channels.'
                                : 'This installation uses host-managed updates. Enable the release manager on the host to switch channels here.'}</p>
                        }>
                            <p class="text-sub text-sm">This setting applies to everyone in the library. Experimental includes changes still being tested.</p>
                            <Show when={current().error}><p class="text-danger text-sm" role="alert">{current().error}</p></Show>
                            <Show when={current().paused}><p class="text-sub text-sm">Automatic updates are paused. Choose a channel to resume.</p></Show>
                            <Show when={current().busy}><p class="text-sub text-sm" role="status">Server update in progress...</p></Show>
                            <div class="flex flex-wrap gap-2">
                                <Show when={current().channel === 'experimental' || current().paused}>
                                    <button disabled={busy()} class={button} onClick={() => change('stable')}>Use Stable</button>
                                </Show>
                                <Show when={current().channel === 'stable' || current().paused}>
                                    <button disabled={busy() || unavailable()} class={button} onClick={() => change('experimental')}>
                                        {unavailable() ? 'Experimental unavailable' : 'Use Experimental'}
                                    </button>
                                </Show>
                            </div>
                            <Show when={unavailable()}>
                                <p class="text-sub text-sm">{current().experimentalAvailable === undefined
                                    ? 'Update the host release manager to check for Experimental builds.'
                                    : 'No newer Experimental build is available. This option will return when there is something new to try.'}</p>
                            </Show>
                            <Show when={current().stableVersion || current().recoveryAt}>
                                <div class="bg-element rounded-md p-3">
                                    <h4 class="text-sm font-bold">Recovery</h4>
                                    <Show when={current().stableVersion}><p class="text-sub mt-1 text-xs">Last Stable build {current().stableVersion}</p></Show>
                                    <Show when={current().recoveryAt}>
                                        {(date) => <p class="text-sub mt-1 text-xs">Recovery point {formatDateTime(date())}</p>}
                                    </Show>
                                    <div class="mt-2 flex flex-wrap gap-2">
                                        <Show when={current().canRollback}>
                                            <button disabled={busy()} class={button} onClick={() => change('rollback')}>Roll back software</button>
                                        </Show>
                                        <Show when={current().recoveryAt}>
                                            <button disabled={busy()} class={`${button} text-danger`} onClick={() => change('recover')}>Restore library...</button>
                                        </Show>
                                    </div>
                                </div>
                            </Show>
                        </Show>
                    )}
                </Show>
            </Show>
        </section>
    )
}
