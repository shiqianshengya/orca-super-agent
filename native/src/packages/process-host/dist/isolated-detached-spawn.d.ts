import { EventEmitter } from 'node:events';
import type { ProcessSpec } from './process-spec';
/** Main installs the native spawner; daemon, relay, and CLI fall back to libuv. Empty cwd: ours. */
export type IsolatedSpawner = (file: string, commandLine: string, cwd: string, environmentBlock: string, onExit: (code: number) => void) => {
    pid: number;
    exitWatchError: number | null;
    breakawayDenied?: boolean;
};
export type DetachedChild = EventEmitter & {
    readonly pid?: number;
    unref(): void;
    kill(signal?: NodeJS.Signals): boolean;
};
export type DetachedSpec = Omit<ProcessSpec, 'stdio' | 'detached' | 'windowsVerbatimArguments'>;
export declare function setIsolatedSpawner(next: IsolatedSpawner | null): void;
/** libuv's make_program_env: required variables filled in, sorted case-insensitively, `\0\0`-ended. */
export declare function buildWindowsEnvironmentBlock(env: NodeJS.ProcessEnv, parentEnv?: NodeJS.ProcessEnv): string;
/**
 * Detached, stdio-ignoring spawn whose child inherits none of Orca's handles on Windows.
 * Falls back to spawnProcess off Windows, without an installed spawner, or for programs that need
 * cmd.exe or a relative-path lookup.
 */
export declare function spawnDetachedWithoutInheritance(spec: DetachedSpec): DetachedChild;
//# sourceMappingURL=isolated-detached-spawn.d.ts.map