import type { ProcessSpec, ProcessResult } from './process-spec';
/** Nonzero exits resolve; spawn errors reject. Tail capture preserves final diagnostics. */
export declare function runProcess(spec: ProcessSpec, outputCapture?: 'head' | 'tail'): Promise<ProcessResult>;
export { runProcessSync } from './run-process-sync';
export { setDefaultProcessLauncher, spawnProcess } from './spawn-process';
//# sourceMappingURL=run-process.d.ts.map