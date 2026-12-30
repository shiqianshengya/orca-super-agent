export type SpawnObserver = (command: string, args: readonly string[], blockMs: number) => void;
/**
 * E2E only: every process-host spawn, in any thread or child that inherits the environment, is
 * appended here as a JSON line, so a guard can see spawns main's own observer never would.
 * Logs full argv, which can include tokens; tests only (main drops it outside e2e mode).
 */
export declare const E2E_SPAWN_LOG_ENV = "ORCA_E2E_SPAWN_LOG";
/** Set only in e2e mode; a stray log variable alone never writes argv or captures stacks. */
export declare const E2E_USER_DATA_DIR_ENV = "ORCA_E2E_USER_DATA_DIR";
export declare function setSpawnObserver(next: SpawnObserver | null): void;
export declare function notifySpawnObserver(command: string, args: readonly string[], blockMs: number): void;
export declare function hasSpawnObserver(): boolean;
//# sourceMappingURL=spawn-observer.d.ts.map