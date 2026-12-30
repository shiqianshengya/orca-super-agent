// Approval consumers share the actual desktop Store and persisted queue shapes.
// Keep only methods/configuration consumed here; no parallel Task, Report, Result,
// Answer or Rework shape and no synthetic defaults for historical rows.
import type {Config as ControllerConfig,DesktopStorage} from './controller-types.mjs';
export type {Wire,Check,Report,Result,Task,EventRow,SubmissionOptions,UpdateExpected,UpdateOptions,AnswerInput,PauseExpected} from './controller-types.mjs';
export type Config=Pick<ControllerConfig,'projectPath'|'dataDir'|'configPath'|'approvals'|'approvalGuard'|'actionPolicy'>;
export type ApprovalStore=Pick<DesktopStorage,'db'|'acquiredOwner'|'verifyMobileBinding'|'statement'|'queueIdentity'|'transaction'|
  'get'|'find'|'pausedBy'|'list'|'put'|'event'|'history'|'controller'|'create'|'update'|'setPaused'|'cancel'|'answer'|'rework'>;