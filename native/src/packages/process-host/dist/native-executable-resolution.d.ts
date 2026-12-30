type Entry = {
    file: string | null;
    stamp: string;
    expiresAt: number;
};
export type NativeExecutableSelection = {
    program: string;
    file: string;
    key?: string;
    entry?: Entry;
};
/** Candidates are not proof of a runnable program; native spawning decides that. */
export declare class NativeExecutableResolver {
    private readonly platform;
    private readonly now;
    private readonly entries;
    private readonly pending;
    constructor(platform?: NodeJS.Platform, now?: () => number);
    private key;
    private store;
    private lookup;
    resolve(program: string, env?: NodeJS.ProcessEnv): NativeExecutableSelection;
    resolveAsync(program: string, env?: NodeJS.ProcessEnv): Promise<NativeExecutableSelection>;
    file(selection: NativeExecutableSelection, env?: NodeJS.ProcessEnv): string;
    nativeFallbackStarted(selection: NativeExecutableSelection): void;
}
export declare const nativeExecutableResolver: NativeExecutableResolver;
export {};
//# sourceMappingURL=native-executable-resolution.d.ts.map