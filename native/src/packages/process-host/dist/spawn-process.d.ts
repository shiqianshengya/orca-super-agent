import type { ChildProcess, ChildProcessWithoutNullStreams } from 'node:child_process';
import type { NativeExecutableSelection } from './native-executable-resolution';
import type { LaunchedProcess, PipedProcessSpec, ProcessSpec } from './process-spec';
/** Callers own stream error handling; unhandled stream errors can crash the host process.
 * A selection from resolveAsync spares this thread the synchronous PATH lookup. */
export declare function spawnProcess(spec: PipedProcessSpec, selection?: NativeExecutableSelection): ChildProcessWithoutNullStreams;
export declare function spawnProcess(spec: ProcessSpec, selection?: NativeExecutableSelection): ChildProcess;
export type ProcessLauncher = (spec: ProcessSpec, outputCapture?: 'head' | 'tail') => LaunchedProcess | null;
/** runProcess uses it for specs without their own launch; returning null spawns on this thread. */
export declare function setDefaultProcessLauncher(next: ProcessLauncher | null): void;
export declare function launchWithDefaultProcessLauncher(spec: ProcessSpec, outputCapture?: 'head' | 'tail'): LaunchedProcess | null;
/** Best-effort root termination; tree termination is handled separately. */
export declare function terminateChild(child: ChildProcess, signal?: NodeJS.Signals): void;
//# sourceMappingURL=spawn-process.d.ts.map