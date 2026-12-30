import type { OrchestrationDb } from '../orchestration-db'
import type { RunBindEffectSink } from '../runs/run-bind-effect-sink'
import type { RunRow } from '../orchestration-records'
import { stampQuestionTakes } from '../messages/mail-taker'
import { runCoordinatorKey } from '../../addressing/orchestration-caller-identity'

/** A Run no one reads mail for: no coordinator, or one that is the chat `retiredChat` names. */
function readerless(run: RunRow, retiredChat?: string): boolean {
  const key = runCoordinatorKey(run)
  if (key.terminalHandle === null && key.paneKey === null) {
    return key.orcaSessionId === null || key.orcaSessionId === retiredChat
  }
  return false
}

/** Worker asks in a Run no one reads are dropped as a take, left unread so a later coordinator can
 *  still answer them; the question reconciler tells their workers. */
export function dropReaderlessRunQuestions(
  db: OrchestrationDb,
  runId: string,
  retiredChat?: string,
  effects: RunBindEffectSink | undefined = undefined
): void {
  const run = db.getRun(runId)
  if (!run || !readerless(run, retiredChat)) {
    return
  }
  const ids = db.db
    .prepare(
      `SELECT q.message_id FROM question_threads q JOIN messages m ON m.id = q.message_id
       WHERE q.run_id = ? AND m.to_handle = ? AND m.read = 0
         AND q.status = 'pending' AND q.taken_by IS NULL
       UNION SELECT r.message_id FROM remote_owned_questions r JOIN messages m ON m.id = r.message_id
       WHERE r.run_id = ? AND m.to_handle = ? AND m.read = 0
         AND r.ended IS NULL AND r.taken_by IS NULL`
    )
    // Node 22.13 sqlite treats numbered ?1/?2 as named parameters when
    // supplied positionally. Bind both UNION arms explicitly and identically.
    .all(runId, `run:${runId}`, runId, `run:${runId}`)
    .flatMap(({ message_id }) => (typeof message_id === 'string' ? [message_id] : []))
  if (ids.length > 0) {
    if (effects) stampQuestionTakes(db, ids, { kind: 'dropped', why: 'no-reader' }, effects)
    else stampQuestionTakes(db, ids, { kind: 'dropped', why: 'no-reader' })
  }
}
