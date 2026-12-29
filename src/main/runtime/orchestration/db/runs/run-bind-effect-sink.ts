import type { OrchestrationDb } from '../orchestration-db'
import type { QuestionEdge } from '../messages/question-edges'

/** Explicit effect capture for a future private, ordinary Run binding path.
 * Omitted by the existing run-use wrapper; it retains its original effects. */
export interface RunBindEffectSink {
  resetAudienceCache(db: OrchestrationDb, mailbox: string): void
  noteEdge(edge: QuestionEdge): void
}