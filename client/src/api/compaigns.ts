import { request } from './http'
import type { CreateCampaignBody, CreateCampaignResult, Meta, OfferShort } from '@/types'

export const getMeta = () => request<Meta>('/meta')

// streamId: the editor's picker passes it, so the server leaves out offers that are already in this stream.
// The campaign form calls it without streamId and gets every offer, as before.
export const searchOffers = (q: string, streamId?: number) =>
    request<OfferShort[]>(
        `/offers?q=${encodeURIComponent(q)}&limit=15${streamId !== undefined ? `&stream_id=${streamId}` : ''}`,
    )

export const createCampaign = (body: CreateCampaignBody) =>
    request<CreateCampaignResult>('/campaigns', { method: 'POST', body })