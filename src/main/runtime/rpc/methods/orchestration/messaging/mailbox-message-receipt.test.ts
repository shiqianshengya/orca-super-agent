import { expect, it } from 'vitest'
import { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import { deliveryReceipt, requireCommittedMailboxReceipt } from './mailbox-message-receipt'

it('keeps an empty check nullable and records only the original real SQLite delivery ID', () => {
  const db = new OrchestrationDb(':memory:')
  try {
    const run = db.createRun({
      objective: 'original mailbox receipt',
      coordinatorHandle: 'coord',
      coordinatorPaneKey: 'tab:11111111-1111-4111-8111-111111111111'
    })
    const args = { db, mailbox: { runId: run.id }, acknowledged: undefined, format: false }
    const empty = deliveryReceipt({ ...args, batch: undefined })
    expect(empty).toMatchObject({ deliveryId: null, count: 0 })
    expect(empty).not.toHaveProperty('deliveryAcknowledged')
    db.insertMessage({ runId: run.id, from: 'worker', to: `run:${run.id}`, subject: 'original' })
    const batch = db.takeRunDelivery({
      runId: run.id,
      consumerGeneration: run.consumer_generation,
      taker: { kind: 'terminal', handle: 'coord' }
    })
    expect(batch).toBeDefined()
    if (!batch) throw new Error('Fixture did not commit an actual batch')
    expect(db.getDeliveryRaw(batch.delivery.id)?.status).toBe('acknowledged')
    const response = deliveryReceipt({ ...args, batch })
    expect(requireCommittedMailboxReceipt(batch, response)).toEqual(response)
    expect(response).toMatchObject({ deliveryId: batch.delivery.id, deliveryAcknowledged: true, count: 1 })
    expect(() => requireCommittedMailboxReceipt(batch, empty)).toThrow(/original delivery/)
    expect(() => requireCommittedMailboxReceipt(batch, { ...response, deliveryId: 'different-delivery' })).toThrow(/original delivery/)
  } finally {
    db.close()
  }
})
