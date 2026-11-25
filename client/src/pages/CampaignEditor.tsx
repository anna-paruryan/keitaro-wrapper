import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { fetchStreams, getMyCampaigns, getSavedStreams } from '@/api/editor'
import StreamCard from '@/components/StreamCard'
import type { Stream } from '@/types'

const STORAGE_KEY = 'editor.campaignId'

type SavedStreams = { campaign_id: number; streams: Stream[] }
type FetchArgs = { id: number; discard: boolean }

// The browser only remembers WHICH campaign was open. The drafts themselves live in our DB.
function loadLastId(): number | null {
    try {
        const id = Number(localStorage.getItem(STORAGE_KEY))
        return Number.isInteger(id) && id > 0 ? id : null
    } catch {
        return null
    }
}

function saveLastId(id: number) {
    try {
        localStorage.setItem(STORAGE_KEY, String(id))
    } catch {
        /* storage may be unavailable: not critical */
    }
}

export default function CampaignEditor() {
    const queryClient = useQueryClient()
    const [activeId, setActiveId] = useState<number | null>(loadLastId) // campaign shown on the page
    const [input, setInput] = useState(() => (activeId ? String(activeId) : ''))
    const [campaignName, setCampaignName] = useState('')
    // Fetch asked for a campaign with unpushed edits: wait for the user to keep or discard them
    const [confirm, setConfirm] = useState<{ id: number; drafts: string[] } | null>(null)

    // Saved state from our DB (no request to Keitaro): this is what restores the page after a reload
    const saved = useQuery({
        queryKey: ['saved-streams', activeId],
        queryFn: () => getSavedStreams(activeId as number),
        enabled: activeId !== null,
        staleTime: Infinity, // the cache is updated by Fetch and by the buttons, no need to refetch
    })

    const myCampaigns = useQuery({ queryKey: ['my-campaigns'], queryFn: getMyCampaigns })

    const fetchMutation = useMutation({
        mutationFn: ({ id, discard }: FetchArgs) => fetchStreams(id, discard),
        onSuccess: (data, { id }) => {
            queryClient.setQueryData(['saved-streams', id], { campaign_id: id, streams: data.streams })
            setActiveId(id)
            setCampaignName(data.campaign.name)
            saveLastId(id)
            const changed = data.streams.filter((s) => s.keitaro_changed).length
            if (changed > 0) {
                toast.warning(
                    `Keitaro was changed under your unpushed edits in ${changed === 1 ? 'one stream' : `${changed} streams`}. ` +
                        'Your drafts are kept: see the warning on the stream.',
                )
            }
        },
        onError: () => {
            // do not leave the previous campaign on screen next to a new ID
            setActiveId(null)
            setCampaignName('')
        },
    })

    // After F5 the name is not in memory any more: take it from the "My campaigns" list
    const title = campaignName || myCampaigns.data?.find((c) => c.id === activeId)?.name

    const id = Number(input)
    const canFetch = Number.isInteger(id) && id > 0 && !fetchMutation.isPending
    const streams = saved.data?.streams ?? []

    // A button returned the updated stream: put it in place of the old one in the cache.
    // The "changed in Keitaro" warning comes only from Fetch: keep it until the draft is pushed or cancelled.
    function replaceStream(updated: Stream) {
        queryClient.setQueryData<SavedStreams>(['saved-streams', activeId], (old) =>
            old
                ? {
                      ...old,
                      streams: old.streams.map((s) =>
                          s.id === updated.id
                              ? { ...updated, keitaro_changed: updated.dirty && Boolean(s.keitaro_changed || updated.keitaro_changed) }
                              : s,
                      ),
                  }
                : old,
        )
    }

    function runFetch(campaignId: number, discard: boolean) {
        setConfirm(null)
        fetchMutation.mutate({ id: campaignId, discard })
    }

    // Fetch never mixes a draft with Keitaro row by row. If the campaign has unpushed edits, ask first:
    // keep them (those streams stay as they are) or discard them (everything is loaded from Keitaro).
    function requestFetch(campaignId: number) {
        const cached = queryClient.getQueryData<SavedStreams>(['saved-streams', campaignId])
        const drafts = (cached?.streams ?? []).filter((s) => s.dirty).map((s) => s.name)
        if (drafts.length > 0) setConfirm({ id: campaignId, drafts })
        else runFetch(campaignId, false)
    }

    function pick(campaignId: number) {
        setInput(String(campaignId))
        requestFetch(campaignId)
    }

    return (
        <>
            <h1 className="title">Editor</h1>
            <p className="hint">Pick one of your campaigns or enter its ID, then fetch its streams from Keitaro.</p>

            {myCampaigns.data && myCampaigns.data.length > 0 && (
                <div className="card">
                    <h2 className="card__title">My campaigns</h2>
                    <div className="toolbar">
                        {myCampaigns.data.slice(0, 8).map((c) => (
                            <button
                                key={c.id}
                                className={`btn btn--small${c.id === activeId ? ' btn--primary' : ''}`}
                                disabled={fetchMutation.isPending}
                                onClick={() => pick(c.id)}
                            >
                                {c.name} · #{c.id}
                            </button>
                        ))}
                    </div>
                </div>
            )}

            <div className="toolbar">
                <input
                    className="input"
                    inputMode="numeric"
                    placeholder="Campaign ID"
                    value={input}
                    onChange={(e) => {
                        setInput(e.target.value.replace(/\D/g, ''))
                        setConfirm(null)
                    }}
                />
                <button className="btn btn--primary" disabled={!canFetch} onClick={() => requestFetch(id)}>
                    {fetchMutation.isPending ? 'Loading…' : 'Fetch Streams'}
                </button>
            </div>

            {confirm && (
                <div className="alert alert--warning" role="alertdialog" aria-labelledby="fetch-confirm-title">
                    <p id="fetch-confirm-title">
                        Campaign #{confirm.id} has unpushed changes in: {confirm.drafts.join(', ')}.
                    </p>
                    <p className="muted">
                        Keep: these streams stay exactly as you left them, the other streams are updated from Keitaro.
                        Discard: every stream is loaded from Keitaro and your changes are lost.
                    </p>
                    <div className="toolbar">
                        <button className="btn btn--primary" onClick={() => runFetch(confirm.id, false)}>
                            Keep my changes
                        </button>
                        <button className="btn btn--danger" onClick={() => runFetch(confirm.id, true)}>
                            Discard changes
                        </button>
                        <button className="btn" onClick={() => setConfirm(null)}>
                            Cancel
                        </button>
                    </div>
                </div>
            )}

            {activeId !== null && (
                <p className="muted">
                    Campaign #{activeId}
                    {title && `: ${title}`}
                </p>
            )}

            {saved.isLoading && <p className="muted">Loading saved streams…</p>}

            {activeId !== null && !saved.isLoading && streams.length === 0 && (
                <p className="muted">Nothing is saved for this campaign yet. Press Fetch Streams.</p>
            )}

            {streams.map((s) => (
                <StreamCard key={s.id} stream={s} onUpdate={replaceStream} />
            ))}
        </>
    )
}