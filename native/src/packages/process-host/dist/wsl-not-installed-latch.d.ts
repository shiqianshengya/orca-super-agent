export declare const WSL_NOT_INSTALLED_CODE = "ENOENT";
export declare function latchWslNotInstalled(): void;
export declare function isWslNotInstalledLatched(): boolean;
/** Throw an ENOENT before a wsl.exe spawn on a host known to have no WSL install. */
export declare function assertWslNotLatchedAbsent(program: string): void;
//# sourceMappingURL=wsl-not-installed-latch.d.ts.map