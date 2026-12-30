import { type ChildProcess } from 'node:child_process';
/** Only a successful taskkill proves the entire tree exited. */
export type WindowsTreeKillVerdict = 'live' | 'unverifiable' | 'exited';
export type SettledWindowsTreeKillVerdict = Exclude<WindowsTreeKillVerdict, 'live'>;
export declare const WINDOWS_TASKKILL_WAIT_MS = 5000;
export declare const WINDOWS_TASKKILL_DEADLINE_MS = 30000;
export declare const WINDOWS_TASKKILL_AFTER_ROOT_EXIT_MS = 2000;
export type WindowsTreeKill = {
    verdict: () => WindowsTreeKillVerdict;
    settled: Promise<SettledWindowsTreeKillVerdict>;
};
type TaskkillLauncher = (rootPid: number) => ChildProcess;
export declare function trackedWindowsTreeKill(child: ChildProcess): WindowsTreeKill | undefined;
/** Any tree kill already started for this handle, settled or not: a second walk could hit a reused pid. */
export declare function windowsTreeKillFor(child: ChildProcess): WindowsTreeKill | undefined;
export declare function inFlightWindowsTreeKill(child: ChildProcess): Promise<SettledWindowsTreeKillVerdict> | undefined;
/** Delay the root fallback until taskkill fails or its deadline expires. */
export declare function startWindowsTreeKill(child: ChildProcess, rootPid: number, killRoot: () => void): WindowsTreeKill;
/** The tracked kill continues even if this caller stops waiting. */
export declare function waitForWindowsTreeKill(kill: WindowsTreeKill, waitMs?: number): Promise<boolean>;
/** Simulates taskkill delays seen on loaded Windows hosts. */
export declare function _setWindowsTaskkillLauncherForTests(launcher: TaskkillLauncher | null): void;
export {};
//# sourceMappingURL=windows-tree-kill.d.ts.map