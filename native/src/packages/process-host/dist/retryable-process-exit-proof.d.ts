export declare class RetryableProcessExitProof<Result> {
    private readonly isProven;
    private inFlight;
    constructor(isProven: (result: Result) => boolean);
    run(proveExit: () => Promise<Result>): Promise<Result>;
    private clear;
}
//# sourceMappingURL=retryable-process-exit-proof.d.ts.map