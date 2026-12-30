import { type ChildProcess, type SpawnOptions, type SpawnSyncOptions, type SpawnSyncReturns, type ExecFileSyncOptions } from 'node:child_process';
import { type NativeExecutableSelection } from './native-executable-resolution';
type AttemptObserver = (file: string, args: readonly string[], blockMs: number) => void;
/** Chromium runs Electron's UI thread at nice -8 and children copy it, so reset theirs (#14639). */
export declare function dropInheritedNiceBoost(pid: number | undefined): void;
export declare function spawnNativeProcess(program: string, args: readonly string[], options: SpawnOptions, selection?: NativeExecutableSelection, observe?: AttemptObserver): ChildProcess;
export declare function spawnNativeProcessSync(program: string, args: readonly string[], options: SpawnSyncOptions, observe?: AttemptObserver): SpawnSyncReturns<Buffer>;
export declare function execNativeFileSync(program: string, args: readonly string[], options: ExecFileSyncOptions, observe?: AttemptObserver): string | Buffer;
export {};
//# sourceMappingURL=native-process-spawn.d.ts.map