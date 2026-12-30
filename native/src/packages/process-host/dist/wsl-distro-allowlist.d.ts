export declare const WSL_DISTRO_ALLOWLIST_ENV = "ORCA_INTERNAL_WSL_DISTRO_ALLOWLIST";
export declare const WSL_DISTRO_NOT_ALLOWLISTED_CODE = "ORCA_WSL_DISTRO_NOT_ALLOWLISTED";
/** A comma-separated list of distro names; any malformed value allows no distro at all. */
export declare function parseWslDistroAllowlist(value: string): ReadonlySet<string> | null;
/** Throw before a wsl.exe call reaches a distro the allowlist excludes. Unset: returns at once. */
export declare function assertWslDistroAllowed(program: string, args: readonly string[] | string): void;
//# sourceMappingURL=wsl-distro-allowlist.d.ts.map