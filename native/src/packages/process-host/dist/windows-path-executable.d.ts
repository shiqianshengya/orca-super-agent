export declare function isBareWindowsExecutable(program: string): boolean;
/**
 * Resolve a bare Windows executable strictly from absolute PATH entries and System32.
 * Never returns a bare name on win32: libuv searches cwd before PATH for bare names,
 * which would execute a repository-planted git.exe / git.com.
 */
export declare function resolveWindowsPathExecutable(program: string, env?: NodeJS.ProcessEnv, platform?: NodeJS.Platform, isFile?: (filePath: string) => boolean): string;
//# sourceMappingURL=windows-path-executable.d.ts.map