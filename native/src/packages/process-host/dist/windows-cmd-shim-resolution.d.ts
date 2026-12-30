export type ParsedWindowsCmdShim = {
    kind: 'node';
    script: string;
    nodePathPrefix?: string;
} | {
    kind: 'direct';
    target: string;
};
/** Returns paths as spelled in the shim, relative to its directory. */
export declare function parseWindowsCmdShim(contents: string): ParsedWindowsCmdShim | null;
export type WindowsCmdShimResolution = {
    program: string;
    prefixArgs: readonly string[];
    /** Set only when the shim itself mutates the environment (pnpm's NODE_PATH). */
    env?: NodeJS.ProcessEnv;
};
/** Pass the actual child environment for PATH lookup and NODE_PATH prepending; null keeps cmd.exe. */
export declare function resolveWindowsCmdShim(program: string, env: NodeJS.ProcessEnv): WindowsCmdShimResolution | null;
//# sourceMappingURL=windows-cmd-shim-resolution.d.ts.map