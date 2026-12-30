import { request } from './api'
import type { EmbedKind } from './embedSearch'

export interface RelatedEntity {
    kind: EmbedKind | 'chat'
    id: string
    title: string
    project_id?: string
    list_id?: string
    node_id?: string
}

export interface Relationships {
    incoming: RelatedEntity[]
    outgoing: RelatedEntity[]
}

export function getRelationships(kind: string, id: string): Promise<Relationships> {
    return request<Relationships>(`/api/v1/relationships?${new URLSearchParams({ kind, id })}`)
}
