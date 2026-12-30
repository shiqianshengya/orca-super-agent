import { type ForkOptions, type SpawnOptions as NodeSpawnOptions, type ChildProcess } from 'node:child_process';
export type ForkSpec = {
    modulePath: string;
    args?: readonly string[];
    cwd?: string;
    env?: NodeJS.ProcessEnv;
    /** Keep the child in its own POSIX process group so it outlives this process. */
    detached?: boolean;
    /** Must keep an `'ipc'` slot; without one the child gets no channel and cannot `send`. */
    stdio?: NodeSpawnOptions['stdio'];
    execPath?: string;
    /** Replaces the inherited process.execArgv (Node/V8 flags placed before the module path). */
    execArgv?: readonly string[];
    /** 'advanced' sends structured clones, so typed arrays survive IPC. */
    serialization?: ForkOptions['serialization'];
};
export declare function forkProcess(spec: ForkSpec): ChildProcess;
//# sourceMappingURL=fork-process.d.ts.map