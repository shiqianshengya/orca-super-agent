import type { SpawnOptions as NodeSpawnOptions } from 'node:child_process';
import type { ProcessSpec } from './process-spec';
export type ResolvedSpawn = {
    file: string;
    args: readonly string[];
    options: NodeSpawnOptions;
};
/** Host-independent for Windows tests; recognized shim I/O failures fall back to cmd.exe. */
export declare function resolveSpawn(spec: ProcessSpec, platform: NodeJS.Platform): ResolvedSpawn;
//# sourceMappingURL=spawn-resolution.d.ts.map