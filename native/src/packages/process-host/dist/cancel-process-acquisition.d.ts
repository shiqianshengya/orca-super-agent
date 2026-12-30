type ExitProvenConnection = {
    close: () => Promise<boolean>;
};
export declare function cancelProcessAcquisition(input: {
    cancel: () => void;
    connection: () => ExitProvenConnection | null;
    exitProven: () => boolean;
    finished: Promise<void>;
}): Promise<boolean>;
export {};
//# sourceMappingURL=cancel-process-acquisition.d.ts.map