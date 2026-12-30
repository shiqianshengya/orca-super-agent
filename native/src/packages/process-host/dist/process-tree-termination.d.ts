import { type ChildProcess } from 'node:child_process';
/** POSIX children must be detached: signaling -pid targets the process group. */
export declare function signalProcessTree(child: ChildProcess, signal?: NodeJS.Signals): Promise<boolean>;
export declare function forceTerminateProcessTree(child: ChildProcess): Promise<boolean>;
/** A stubbed child leaves both undefined; only a real code or signal proves exit. */
export declare function childProcessHasExited(child: Pick<ChildProcess, 'exitCode' | 'signalCode'>): boolean;
/** One process-table read: true only when the group is gone or every member is a zombie; a failed read proves nothing. */
export declare function posixProcessGroupQuiet(processGroupId: number): Promise<boolean>;
export declare function processGroupExists(processGroupId: number): boolean;
//# sourceMappingURL=process-tree-termination.d.ts.map