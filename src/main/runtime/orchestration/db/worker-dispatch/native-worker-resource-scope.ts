import { randomUUID } from 'node:crypto'
import type { OrchestrationDb } from '../orchestration-db'
import type { DispatchCreator } from '../dispatch-depth'
import { OrchestrationError } from '../../orchestration-error'
import {isEquivalentPaneKey,paneKeyMatchSuffix} from '../pane-key-match'

// Installed after migrations. Records facts at the existing resource/admission boundaries, not
// provider termination. Never backfill coverage on an existing dispatch: its earlier resource
// history may have disappeared. Any unresolved extra resource keeps singleton STOP ineligible.
export const NATIVE_WORKER_RESOURCE_SCOPE_SCHEMA = `
CREATE TABLE IF NOT EXISTS native_worker_scope_tracks (
  dispatch_id TEXT PRIMARY KEY, runtime_id TEXT NOT NULL
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS native_worker_scope_events (
  id TEXT PRIMARY KEY, dispatch_id TEXT NOT NULL, kind TEXT NOT NULL, resource_key TEXT,
  caller_handle TEXT, caller_pane_key TEXT, caller_session_id TEXT,
  recorded_at TEXT NOT NULL DEFAULT (datetime('now'))
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS idx_native_worker_scope_event_dispatch ON native_worker_scope_events(dispatch_id);
CREATE INDEX IF NOT EXISTS idx_native_worker_scope_unattributed_handle ON native_worker_scope_events(caller_handle) WHERE dispatch_id='';
CREATE INDEX IF NOT EXISTS idx_native_worker_scope_unattributed_session ON native_worker_scope_events(caller_session_id) WHERE dispatch_id='';
CREATE TABLE IF NOT EXISTS native_worker_scope_seals (
  dispatch_id TEXT PRIMARY KEY, native_id TEXT NOT NULL UNIQUE,
  target_hash TEXT NOT NULL, terminal_handle TEXT NOT NULL, pane_key TEXT,
  process_incarnation TEXT, orca_session_id TEXT
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS idx_native_worker_scope_seal_handle ON native_worker_scope_seals(terminal_handle,process_incarnation);
CREATE INDEX IF NOT EXISTS idx_native_worker_scope_seal_process ON native_worker_scope_seals(process_incarnation);
CREATE INDEX IF NOT EXISTS idx_native_worker_scope_seal_session ON native_worker_scope_seals(orca_session_id);
CREATE TRIGGER IF NOT EXISTS native_worker_scope_track_no_replace BEFORE INSERT ON native_worker_scope_tracks
WHEN EXISTS (SELECT 1 FROM native_worker_scope_tracks WHERE dispatch_id=NEW.dispatch_id)
BEGIN SELECT RAISE(ABORT,'native worker scope history retained'); END;
CREATE TRIGGER IF NOT EXISTS native_worker_scope_track_no_update BEFORE UPDATE ON native_worker_scope_tracks
BEGIN SELECT RAISE(ABORT,'native worker scope history immutable'); END;
CREATE TRIGGER IF NOT EXISTS native_worker_scope_track_no_delete BEFORE DELETE ON native_worker_scope_tracks
BEGIN SELECT RAISE(ABORT,'native worker scope history retained'); END;
CREATE TRIGGER IF NOT EXISTS native_worker_scope_event_no_replace BEFORE INSERT ON native_worker_scope_events
WHEN EXISTS (SELECT 1 FROM native_worker_scope_events WHERE id=NEW.id)
BEGIN SELECT RAISE(ABORT,'native worker scope event retained'); END;
CREATE TRIGGER IF NOT EXISTS native_worker_scope_event_no_update BEFORE UPDATE ON native_worker_scope_events
BEGIN SELECT RAISE(ABORT,'native worker scope event immutable'); END;
CREATE TRIGGER IF NOT EXISTS native_worker_scope_event_no_delete BEFORE DELETE ON native_worker_scope_events
BEGIN SELECT RAISE(ABORT,'native worker scope event retained'); END;
CREATE TRIGGER IF NOT EXISTS native_worker_scope_seal_no_replace BEFORE INSERT ON native_worker_scope_seals
WHEN EXISTS (SELECT 1 FROM native_worker_scope_seals WHERE dispatch_id=NEW.dispatch_id OR native_id=NEW.native_id)
BEGIN SELECT RAISE(ABORT,'native worker scope seal retained'); END;
CREATE TRIGGER IF NOT EXISTS native_worker_scope_seal_no_update BEFORE UPDATE ON native_worker_scope_seals
BEGIN SELECT RAISE(ABORT,'native worker scope seal immutable'); END;
CREATE TRIGGER IF NOT EXISTS native_worker_scope_seal_no_delete BEFORE DELETE ON native_worker_scope_seals
BEGIN SELECT RAISE(ABORT,'native worker scope seal retained'); END;

-- A bound terminal's association can be dropped before close, or transferred by an upsert.
-- Retain both old and new identities; deletion or a close error never erase the observation.
CREATE TRIGGER IF NOT EXISTS native_worker_scope_bound_insert AFTER INSERT ON worker_bound_terminals
BEGIN INSERT INTO native_worker_scope_events(id,dispatch_id,kind,resource_key)
  VALUES(lower(hex(randomblob(16))),NEW.dispatch_id,'bound-terminal',json_array(NEW.terminal_handle,NEW.pane_key,NEW.role)); END;
CREATE TRIGGER IF NOT EXISTS native_worker_scope_bound_update AFTER UPDATE OF dispatch_id,terminal_handle,pane_key,role ON worker_bound_terminals
BEGIN
  INSERT INTO native_worker_scope_events(id,dispatch_id,kind,resource_key)
    VALUES(lower(hex(randomblob(16))),OLD.dispatch_id,'bound-terminal',json_array(OLD.terminal_handle,OLD.pane_key,OLD.role));
  INSERT INTO native_worker_scope_events(id,dispatch_id,kind,resource_key)
    VALUES(lower(hex(randomblob(16))),NEW.dispatch_id,'bound-terminal',json_array(NEW.terminal_handle,NEW.pane_key,NEW.role));
END;
CREATE TRIGGER IF NOT EXISTS native_worker_scope_bound_delete BEFORE DELETE ON worker_bound_terminals
BEGIN INSERT INTO native_worker_scope_events(id,dispatch_id,kind,resource_key)
  VALUES(lower(hex(randomblob(16))),OLD.dispatch_id,'bound-terminal',json_array(OLD.terminal_handle,OLD.pane_key,OLD.role)); END;
CREATE TRIGGER IF NOT EXISTS native_worker_scope_child_insert AFTER INSERT ON dispatch_contexts
WHEN NEW.creator_dispatch_id IS NOT NULL
BEGIN INSERT INTO native_worker_scope_events(id,dispatch_id,kind,resource_key)
  VALUES(lower(hex(randomblob(16))),NEW.creator_dispatch_id,'helper-dispatch',NEW.id); END;
CREATE TRIGGER IF NOT EXISTS native_worker_scope_child_update AFTER UPDATE OF creator_dispatch_id ON dispatch_contexts
WHEN OLD.creator_dispatch_id IS NOT NEW.creator_dispatch_id
BEGIN
  INSERT INTO native_worker_scope_events(id,dispatch_id,kind,resource_key)
    SELECT lower(hex(randomblob(16))),OLD.creator_dispatch_id,'helper-dispatch',OLD.id WHERE OLD.creator_dispatch_id IS NOT NULL;
  INSERT INTO native_worker_scope_events(id,dispatch_id,kind,resource_key)
    SELECT lower(hex(randomblob(16))),NEW.creator_dispatch_id,'helper-dispatch',NEW.id WHERE NEW.creator_dispatch_id IS NOT NULL;
END;
CREATE TRIGGER IF NOT EXISTS native_worker_scope_child_delete BEFORE DELETE ON dispatch_contexts
WHEN OLD.creator_dispatch_id IS NOT NULL
BEGIN INSERT INTO native_worker_scope_events(id,dispatch_id,kind,resource_key)
  VALUES(lower(hex(randomblob(16))),OLD.creator_dispatch_id,'helper-dispatch',OLD.id); END;

-- A runtime handover or a replaced primary resource can hide a previously admitted leaf.
-- The original history stays even if a later update restores the same visible row.
CREATE TRIGGER IF NOT EXISTS native_worker_scope_runtime_change AFTER UPDATE OF runtime_epoch ON worker_dispatches
WHEN OLD.runtime_epoch IS NOT NEW.runtime_epoch
BEGIN INSERT INTO native_worker_scope_events(id,dispatch_id,kind,resource_key)
  VALUES(lower(hex(randomblob(16))),OLD.dispatch_id,'runtime-changed',json_array(OLD.runtime_epoch,NEW.runtime_epoch)); END;
CREATE TRIGGER IF NOT EXISTS native_worker_scope_dispatch_replaced BEFORE INSERT ON worker_dispatches
WHEN EXISTS(SELECT 1 FROM worker_dispatches WHERE dispatch_id=NEW.dispatch_id)
BEGIN INSERT INTO native_worker_scope_events(id,dispatch_id,kind,resource_key)
  SELECT lower(hex(randomblob(16))),dispatch_id,'worker-dispatch-replaced',runtime_epoch FROM worker_dispatches WHERE dispatch_id=NEW.dispatch_id; END;
CREATE TRIGGER IF NOT EXISTS native_worker_scope_dispatch_removed BEFORE DELETE ON worker_dispatches
BEGIN INSERT INTO native_worker_scope_events(id,dispatch_id,kind,resource_key)
  VALUES(lower(hex(randomblob(16))),OLD.dispatch_id,'worker-dispatch-removed',OLD.runtime_epoch); END;
CREATE TRIGGER IF NOT EXISTS native_worker_scope_root_resource_replace BEFORE INSERT ON worker_terminal_resources
WHEN EXISTS(SELECT 1 FROM worker_terminal_resources WHERE id=NEW.id OR owner_dispatch_id=NEW.owner_dispatch_id)
BEGIN
  INSERT INTO native_worker_scope_events(id,dispatch_id,kind,resource_key)
    SELECT lower(hex(randomblob(16))),owner_dispatch_id,'root-resource-replaced',json_array(id,process_incarnation)
      FROM worker_terminal_resources WHERE id=NEW.id OR owner_dispatch_id=NEW.owner_dispatch_id;
  INSERT INTO native_worker_scope_events(id,dispatch_id,kind,resource_key)
    SELECT lower(hex(randomblob(16))),origin_dispatch_id,'root-resource-replaced',json_array(id,process_incarnation)
      FROM worker_terminal_resources WHERE (id=NEW.id OR owner_dispatch_id=NEW.owner_dispatch_id) AND origin_dispatch_id!=owner_dispatch_id;
END;
CREATE TRIGGER IF NOT EXISTS native_worker_scope_root_resource_change AFTER UPDATE OF owner_dispatch_id,origin_dispatch_id,process_incarnation ON worker_terminal_resources
WHEN OLD.owner_dispatch_id IS NOT NEW.owner_dispatch_id OR OLD.origin_dispatch_id IS NOT NEW.origin_dispatch_id OR OLD.process_incarnation IS NOT NEW.process_incarnation
BEGIN
  INSERT INTO native_worker_scope_events(id,dispatch_id,kind,resource_key)
    VALUES(lower(hex(randomblob(16))),OLD.owner_dispatch_id,'root-resource-changed',json_array(OLD.id,OLD.process_incarnation));
  INSERT INTO native_worker_scope_events(id,dispatch_id,kind,resource_key)
    SELECT lower(hex(randomblob(16))),OLD.origin_dispatch_id,'root-resource-changed',json_array(OLD.id,OLD.process_incarnation)
      WHERE OLD.origin_dispatch_id!=OLD.owner_dispatch_id;
  INSERT INTO native_worker_scope_events(id,dispatch_id,kind,resource_key)
    VALUES(lower(hex(randomblob(16))),NEW.owner_dispatch_id,'root-resource-changed',json_array(NEW.id,NEW.process_incarnation));
  INSERT INTO native_worker_scope_events(id,dispatch_id,kind,resource_key)
    SELECT lower(hex(randomblob(16))),NEW.origin_dispatch_id,'root-resource-changed',json_array(NEW.id,NEW.process_incarnation)
      WHERE NEW.origin_dispatch_id!=NEW.owner_dispatch_id;
END;
-- Prior ordinary release admission is not proof of physical execution OR nonexecution. A deferred
-- request can restore not_requested, and changed provider custody can restore current visible pins.
-- Pure user Keep/Allow toggles alone never admit a physical close; do not penalize those choices.
CREATE TRIGGER IF NOT EXISTS native_worker_scope_root_endpoint_release_change
AFTER UPDATE OF endpoint_id,endpoint_incarnation,host_scope,ownership_state,release_state ON worker_terminal_resources
WHEN OLD.endpoint_id IS NOT NEW.endpoint_id OR OLD.endpoint_incarnation IS NOT NEW.endpoint_incarnation
  OR OLD.host_scope IS NOT NEW.host_scope OR OLD.ownership_state IS NOT NEW.ownership_state OR
  (OLD.release_state IS NOT NEW.release_state AND (
    OLD.release_state IN ('requested','releasing','unknown','released') OR NEW.release_state IN ('requested','releasing','unknown','released')
    OR (OLD.release_state='retained' AND COALESCE(OLD.retained_reason,'') NOT IN ('user_kept','user_requested'))
    OR (NEW.release_state='retained' AND COALESCE(NEW.retained_reason,'') NOT IN ('user_kept','user_requested'))))
BEGIN
  INSERT INTO native_worker_scope_events(id,dispatch_id,kind,resource_key)
    VALUES(lower(hex(randomblob(16))),OLD.owner_dispatch_id,'root-custody-release-changed',
      json_array(OLD.id,OLD.endpoint_id,OLD.endpoint_incarnation,OLD.host_scope,OLD.ownership_state,OLD.release_state,NEW.release_state));
  INSERT INTO native_worker_scope_events(id,dispatch_id,kind,resource_key)
    SELECT lower(hex(randomblob(16))),OLD.origin_dispatch_id,'root-custody-release-changed',json_array(OLD.id,OLD.release_state,NEW.release_state)
      WHERE OLD.origin_dispatch_id!=OLD.owner_dispatch_id;
END;
CREATE TRIGGER IF NOT EXISTS native_worker_scope_root_resource_delete BEFORE DELETE ON worker_terminal_resources
BEGIN
  INSERT INTO native_worker_scope_events(id,dispatch_id,kind,resource_key)
    VALUES(lower(hex(randomblob(16))),OLD.owner_dispatch_id,'root-resource-removed',json_array(OLD.id,OLD.process_incarnation));
  INSERT INTO native_worker_scope_events(id,dispatch_id,kind,resource_key)
    SELECT lower(hex(randomblob(16))),OLD.origin_dispatch_id,'root-resource-removed',json_array(OLD.id,OLD.process_incarnation)
      WHERE OLD.origin_dispatch_id!=OLD.owner_dispatch_id;
END;
`

/** Called only in the real worker-start transaction before any asynchronous placement. */
export function trackNativeWorkerResourceScope(db: OrchestrationDb, dispatchId: string,runtimeId:string|undefined): void {
  if(!db.db.isTransaction)throw Error('scope history requires native writer transaction')
  if(runtimeId)db.db.prepare('INSERT INTO native_worker_scope_tracks(dispatch_id,runtime_id) VALUES(?,?)').run(dispatchId,runtimeId)
}
export function nativeSingletonScopeClear(db: OrchestrationDb, dispatchId: string): boolean {
  const d=db.getDispatchContextById(dispatchId),w=db.getWorkerDispatch(dispatchId)
  if(!d||!w?.runtime_epoch||!db.db.prepare(`SELECT 1 FROM native_worker_scope_tracks t WHERE t.dispatch_id=? AND t.runtime_id=?
    AND NOT EXISTS (SELECT 1 FROM native_worker_scope_events e WHERE e.dispatch_id=t.dispatch_id)`).get(dispatchId,w.runtime_epoch))return false
  const unknown=db.db.prepare(`SELECT caller_handle,caller_pane_key,caller_session_id FROM native_worker_scope_events
    WHERE dispatch_id='' AND (caller_handle=? OR caller_session_id=? OR caller_pane_key=? OR
      substr(caller_pane_key,instr(caller_pane_key,':')+1)=?)`)
    .all(d.assignee_handle,d.assignee_orca_session_id,d.assignee_pane_key,d.assignee_pane_key?paneKeyMatchSuffix(d.assignee_pane_key):null)
  // Such a request may already have created another resource before custody became resolvable.
  // No current bound row is not evidence to erase the observed claimant.
  return !unknown.some(r=>(!!d.assignee_handle&&r.caller_handle===d.assignee_handle)||
    (!!d.assignee_orca_session_id&&r.caller_session_id===d.assignee_orca_session_id)||
    (typeof r.caller_pane_key==='string'&&!!d.assignee_pane_key&&isEquivalentPaneKey(r.caller_pane_key,d.assignee_pane_key)))
}
export function nativeScopeSealMatches(db: OrchestrationDb, dispatchId: string, nativeId: string, pin: string): boolean {
  return !!db.db.prepare('SELECT 1 FROM native_worker_scope_seals WHERE dispatch_id=? AND native_id=? AND target_hash=?')
    .get(dispatchId,nativeId,pin)
}
export function sealedNativeWorkerResourceScope(db:OrchestrationDb,dispatchId:string):boolean {
  return !!db.db.prepare('SELECT 1 FROM native_worker_scope_seals WHERE dispatch_id=?').get(dispatchId)
}
export function assertNativeWorkerResourceScopeOpen(db: OrchestrationDb, dispatchId: string): void {
  if (sealedNativeWorkerResourceScope(db,dispatchId))
    throw new OrchestrationError('consumer_fenced','Original native worker resource scope has closed.',{effectsApplied:false})
}

/** Before the real provider call. Never remove this record on a failed or lost result. */
export function recordNativeWorkerScopeEffect(db: OrchestrationDb, dispatchId: string,
  kind: 'terminal-create'|'terminal-split'|'agent-team-split'|'worker-worktree-provision'|'remote-worker-start'|'local-worker-start'|'context-dispatch', resourceKey: string | null): void {
  if(!db.db.isTransaction)throw Error('scope admission requires native writer transaction')
  assertNativeWorkerResourceScopeOpen(db,dispatchId)
  db.db.prepare('INSERT INTO native_worker_scope_events(id,dispatch_id,kind,resource_key) VALUES(?,?,?,?)')
    .run(randomUUID(),dispatchId,kind,resourceKey)
}

/** Retain a request's source even when its owned Worker has not attached a terminal yet.
 * An unresolved source can never positively attest ownership or exit. */
export function recordUnattributedWorkerTerminalAdmission(db:OrchestrationDb,
  kind:'terminal-create'|'terminal-split'|'agent-team-split'|'remote-worker-start'|'local-worker-start'|'context-dispatch',
  evidence:{terminalHandle?:string;paneKey?:string;agentSessionId?:string}):void {
  if(!db.db.isTransaction)throw Error('scope admission requires native writer transaction')
  db.db.prepare(`INSERT INTO native_worker_scope_events(id,dispatch_id,kind,resource_key,caller_handle,caller_pane_key,caller_session_id)
    VALUES(?,'',?,NULL,?,?,?)`).run(randomUUID(),kind,evidence.terminalHandle??null,evidence.paneKey??null,evidence.agentSessionId??null)
}
export function assertNativeCallerEvidenceScopeOpen(db:OrchestrationDb,
  evidence:{terminalHandle?:string;paneKey?:string;agentSessionId?:string},incarnation:string|null):void {
  const rows=db.db.prepare(`SELECT terminal_handle,pane_key,process_incarnation,orca_session_id FROM native_worker_scope_seals WHERE
    terminal_handle=? OR process_incarnation=? OR orca_session_id=? OR pane_key=? OR substr(pane_key,instr(pane_key,':')+1)=?`)
      .all(evidence.terminalHandle??null,incarnation,evidence.agentSessionId??null,evidence.paneKey??null,
        evidence.paneKey?paneKeyMatchSuffix(evidence.paneKey):null)
  if(rows.some(r=>(!!incarnation&&r.process_incarnation===incarnation)||
    (!!evidence.agentSessionId&&r.orca_session_id===evidence.agentSessionId)||
    (!incarnation&&((!!evidence.terminalHandle&&r.terminal_handle===evidence.terminalHandle)||
      (typeof r.pane_key==='string'&&!!evidence.paneKey&&isEquivalentPaneKey(r.pane_key,evidence.paneKey))))))
    throw new OrchestrationError('consumer_fenced','Original native worker resource scope has closed.',{effectsApplied:false})
}

/** The creator passed by the actual RPC includes runtime-attested process incarnation.
 * Prevent a revoked creator becoming an apparent system root through the active lookup. */
export function assertNativeCreatorScopeOpen(db:OrchestrationDb,creator:DispatchCreator, creatorId?:string|null):void {
  if(creatorId)assertNativeWorkerResourceScopeOpen(db,creatorId)
  if(creator.kind==='system')return
  const sealed=creator.kind==='terminal'
    ? db.db.prepare(`SELECT 1 FROM native_worker_scope_seals WHERE
        (process_incarnation IS NOT NULL AND process_incarnation=?) OR
        (terminal_handle=? AND ? IS NULL) OR (orca_session_id IS NOT NULL AND orca_session_id=?) LIMIT 1`)
        .get(creator.processIncarnation??null,creator.handle,creator.processIncarnation??null,creator.orcaSessionId??null)
    : db.db.prepare('SELECT 1 FROM native_worker_scope_seals WHERE orca_session_id=? LIMIT 1').get(creator.orcaSessionId)
  const unresolvedPane=creator.kind==='terminal'&&!creator.processIncarnation&&creator.paneKey
    ? db.db.prepare("SELECT pane_key FROM native_worker_scope_seals WHERE pane_key=? OR substr(pane_key,instr(pane_key,':')+1)=?")
        .all(creator.paneKey,paneKeyMatchSuffix(creator.paneKey))
        .some(row=>typeof row.pane_key==='string'&&isEquivalentPaneKey(row.pane_key,creator.paneKey!))
    : false
  if(sealed||unresolvedPane)throw new OrchestrationError('consumer_fenced','Original native worker creator scope has closed.',{effectsApplied:false})
}

/** A context-only/self-created Dispatch can lack creator_dispatch_id; remote placement has no
 * such column. Attribute even those actual admissions to the local creator identity in the same write. */
export function recordNativeCreatorAdmission(db:OrchestrationDb,creator:DispatchCreator,
  kind:'remote-worker-start'|'local-worker-start'|'context-dispatch',resourceKey:string,creatorId?:string|null):void {
  assertNativeCreatorScopeOpen(db,creator,creatorId)
  if(creator.kind==='system')return
  const rows=creator.kind==='terminal'
    ? db.db.prepare(`SELECT id FROM dispatch_contexts WHERE status IN ('pending','dispatched') AND
        (assignee_handle=? OR (process_incarnation IS NOT NULL AND process_incarnation=?) OR
        (assignee_orca_session_id IS NOT NULL AND assignee_orca_session_id=?))`)
      .all(creator.handle,creator.processIncarnation??null,creator.orcaSessionId??null)
    : db.db.prepare(`SELECT id FROM dispatch_contexts WHERE status IN ('pending','dispatched') AND assignee_orca_session_id=?`).all(creator.orcaSessionId)
  const local=creator.kind==='terminal'?db.findActiveDispatchForAssignee(creator.handle,creator.paneKey):undefined
  const ids=new Set(rows.flatMap(row=>typeof row.id==='string'?[row.id]:[]))
  if(local)ids.add(local.id)
  for(const id of ids)recordNativeWorkerScopeEffect(db,id,kind,resourceKey)
  if(!ids.size)recordUnattributedWorkerTerminalAdmission(db,kind,creator.kind==='terminal'?
    {terminalHandle:creator.handle,paneKey:creator.paneKey,agentSessionId:creator.orcaSessionId??undefined}:
    {agentSessionId:creator.orcaSessionId})
}
