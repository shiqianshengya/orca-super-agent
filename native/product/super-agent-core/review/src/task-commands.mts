import { Approvals } from './approvals.mjs';
import { handoffFor, projectNotes } from './handoff.mjs';

import type {ApprovalStore,Config,Task,Wire,UpdateExpected,UpdateOptions,AnswerInput,PauseExpected} from './approval-types.mjs';
export type TaskInput = Wire & {
  id?:string|undefined;version?:number|undefined;text?:string|undefined;recentRoots?:boolean|undefined;questionId?:string|undefined;
  requestId?:string|undefined;requiresGitHub?:boolean|undefined;
  expected?:unknown;decision?:string|undefined;confirmation?:unknown;status?:string|undefined;
  evidenceHash?:string|undefined;branch?:string|undefined;type?:string|undefined;target?:unknown;
  childId?:string|undefined;all?:boolean|undefined;backup?:string|undefined;description?:string|undefined;
  page?:number;query?:string;section?:string;pausedAt?:string|undefined;
};
type Board=ReturnType<Approvals['snapshot']>;
export function taskCommand(store:ApprovalStore,config:Config,operation:'listApprovals',input?:TaskInput):Board;
export function taskCommand(store:ApprovalStore,config:Config,operation:'unpause',input:TaskInput):Task;
export function taskCommand(store:ApprovalStore,config:Config,operation:'answer',input:TaskInput):ReturnType<ApprovalStore['answer']>;
export function taskCommand(store:ApprovalStore,config:Config,operation:'rework',input:TaskInput):ReturnType<ApprovalStore['rework']>;
export function taskCommand(store:ApprovalStore,config:Config,operation:string,input?:TaskInput):unknown;
export function taskCommand(store:ApprovalStore,config:Config,operation:string,input:TaskInput = {}) {
  const { id, version, text } = input;
  switch (operation) {
    case 'status': return id ? store.get(id!) : store.list({ recentRoots: input.recentRoots });
    case 'submit': return store.create(text!, input);
    case 'update': return store.update(id!, text!, input as UpdateOptions);
    case 'pause': return store.setPaused(id!, true);
    case 'unpause': return store.setPaused(id!, false, input.expected as PauseExpected|undefined);
    case 'cancel': return store.cancel(id!) ?? store.get(id!);
    case 'answer': return store.answer(id!, input as AnswerInput);
    case 'memory': return projectNotes(store, 40);
    case 'handoff': {
      const task = store.get(id!);
      if (version !== undefined && task.version !== version) throw new Error('任务版本已变化，请刷新后查看交接。');
      return handoffFor(store, task);
    }
    case 'continueBlocked': {
      const instruction = typeof text === 'string' ? text.trim() : '';
      if (!instruction || instruction.length > 1200) throw new Error('请提供 1 至 1200 个字符的补充内容。');
      const expected = { version, state: 'needs_input', withoutQuestion: true } as UpdateExpected;
      return { id: store.update(id!, instruction, { expected })!.id };
    }
  }
  if (operation !== 'listApprovals' && !config.approvals) throw new Error('此项目尚未启用审批。');
  const approvals = new Approvals(store, config, {existingOnly:Boolean(store.verifyMobileBinding)});
  switch (operation) {
    case 'listApprovals': return approvals.snapshot(input);
    case 'decide': return approvals.decide(id!, input.decision!, input);
    case 'recordExecution': return approvals.recordExecution(id!,input.status!,input.evidenceHash);
    case 'review':
    case 'prepare': return approvals[operation](id!, version!);
    case 'prepareMerge': return approvals.prepareMerge(id!, version!, input.branch);
    case 'prepareManual': return approvals.prepareManual(id!, version!, input.type!, input.target, input);
    case 'rework': return store.rework(id!, version!, text!, { childId: input.childId, all: input.all,
      isAccepted: (taskId, taskVersion) => {
        approvals.ensureDelivered(store.get(taskId));
        return Boolean(approvals.byTask(taskId, taskVersion, 'review'));
      } });
    default: throw new Error('未知任务操作。');
  }
}
