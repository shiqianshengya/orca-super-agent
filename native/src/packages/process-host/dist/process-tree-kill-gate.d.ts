/** Windows tree walks can target reused PIDs; POSIX groups contain only Orca-assigned processes. */
export type ProcessTreeKillScope = 'win-taskkill-tree' | 'posix-process-group';
export type ProcessTreeKill = {
    pid: number;
    site: string;
    scope: ProcessTreeKillScope;
};
/** Refusal forbids the PID-based tree walk; callers must still kill the root through its handle. */
type ProcessTreeKillGate = (kill: ProcessTreeKill) => boolean;
export declare function setProcessTreeKillGate(next: ProcessTreeKillGate | null): void;
export declare function admitProcessTreeKill(kill: ProcessTreeKill): boolean;
export {};
//# sourceMappingURL=process-tree-kill-gate.d.ts.map