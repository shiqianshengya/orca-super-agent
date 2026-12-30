export declare function closeProcessRegistry(input: {
    attempts: number;
    hasEntries: () => boolean;
    entryIds: () => Iterable<string>;
    closeEntry: (id: string) => Promise<boolean>;
    failureMessage: string;
}): Promise<void>;
//# sourceMappingURL=close-process-registry.d.ts.map