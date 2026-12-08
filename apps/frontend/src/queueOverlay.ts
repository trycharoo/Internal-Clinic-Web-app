import type { AllergyDiscrepancy, QueueEntry } from './clinic'
import type { ServerTicket } from './api'

// The server owns each ticket (number, lane, status, stage, encounter reference). What only this browser knows lives in
// this overlay, keyed by the server ticket id: the local chart a ticket is linked to, the triage form, and the allergy
// difference the doctor must review. The overlay never changes server data and never decides whether a ticket exists.

export const QUEUE_OVERLAY_KEY = 'northstar-demo-queue-overlay-v1'

export type QueueTriage = NonNullable<QueueEntry['triage']>
export type TicketOverlay = {
  patientId?: string
  triage?: QueueTriage
  allergyDiscrepancy?: AllergyDiscrepancy
}
export type QueueOverlay = Record<string, TicketOverlay>

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isTriage(value: unknown): value is QueueTriage {
  return isRecord(value) && ['complaint', 'notes', 'bloodPressure', 'weight', 'temperature'].every((key) => typeof value[key] === 'string')
}

function isDiscrepancy(value: unknown): value is AllergyDiscrepancy {
  return isRecord(value) && typeof value.documentedAllergy === 'string'
    && (value.reportedStatus === 'none' || value.reportedStatus === 'unknown')
}

// Unknown or malformed stored data is dropped rather than trusted; the server copy of each ticket is unaffected.
export function parseQueueOverlay(value: unknown): QueueOverlay | null {
  if (value === null) return {}
  if (!isRecord(value)) return null
  const overlay: QueueOverlay = {}
  for (const [ticketId, item] of Object.entries(value)) {
    if (!isRecord(item)) continue
    const entry: TicketOverlay = {}
    if (typeof item.patientId === 'string') entry.patientId = item.patientId
    if (isTriage(item.triage)) entry.triage = item.triage
    if (isDiscrepancy(item.allergyDiscrepancy)) entry.allergyDiscrepancy = item.allergyDiscrepancy
    if (Object.keys(entry).length > 0) overlay[ticketId] = entry
  }
  return overlay
}

export function updateOverlay(overlay: QueueOverlay, ticketId: string, patch: TicketOverlay): QueueOverlay {
  return { ...overlay, [ticketId]: { ...overlay[ticketId], ...patch } }
}

// The queue as the views show it: server tickets with this browser's overlay applied. A missing stage is treated as
// ready for the doctor, which is what the check-in and manual entry paths create.
export function mergeQueueEntries(tickets: ServerTicket[], overlay: QueueOverlay): QueueEntry[] {
  return tickets.map((ticket) => {
    const local = overlay[ticket.id] ?? {}
    return {
      id: ticket.id,
      number: ticket.number,
      name: ticket.name,
      phone: ticket.phone ?? '',
      joinedAt: ticket.joinedAt,
      status: ticket.status,
      stage: ticket.stage ?? 'ready',
      lane: ticket.lane,
      birthDate: ticket.birthDate,
      reportedAllergyStatus: ticket.reportedAllergyStatus,
      reportedAllergy: ticket.reportedAllergy,
      reportedReason: ticket.reportedReason,
      reportedSymptoms: ticket.reportedSymptoms,
      addedBy: ticket.addedBy,
      encounterId: ticket.encounterId,
      patientId: local.patientId,
      triage: local.triage,
      allergyDiscrepancy: local.allergyDiscrepancy,
    }
  })
}
