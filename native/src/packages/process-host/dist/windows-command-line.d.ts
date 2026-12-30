/** Uses MSVC 2008+ argv quoting; CommandLineToArgvW misreads its doubled quotes. */
export declare function quoteWindowsArgument(value: string): string;
export declare function quoteWindowsArgumentLikeLibuv(value: string): string;
export declare function quoteWindowsCmdArgument(value: string): string;
/** Parses MSVC 2008+ argv rules, where doubled quotes stay inside quoted runs. */
export declare function parseWindowsCommandLine(line: string): string[];
/** Distinguishes cmd.exe line-break limits from agent failures. */
export declare class WindowsCmdLineBreakError extends Error {
    constructor();
}
export declare function validateWindowsCmdArguments(values: readonly string[]): void;
/** Requires windowsVerbatimArguments:true and shell:false to preserve quoting and windowsHide. */
export declare function buildWindowsCmdShimCommandLine(program: string, args: readonly string[]): string;
export declare function isCmdInterpretedProgram(program: string): boolean;
//# sourceMappingURL=windows-command-line.d.ts.map