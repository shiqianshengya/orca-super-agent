import type { ChildProcess } from 'node:child_process';
export declare const PROCESS_EXIT_GRACE_MS = 2000;
/** Only for children launched in an owned native POSIX group. Normal close preserves hook daemons. */
export declare function createPosixGroupTermination(child: ChildProcess, onTerminated: () => void, waitForGroup?: boolean): {
    stop: () => Promise<boolean>;
    close: () => void;
};
//# sourceMappingURL=posix-group-termination.d.ts.map