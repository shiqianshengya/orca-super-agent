"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.RetryableProcessExitProof = void 0;
class RetryableProcessExitProof {
    isProven;
    inFlight = null;
    constructor(isProven) {
        this.isProven = isProven;
    }
    run(proveExit) {
        if (this.inFlight) {
            return this.inFlight;
        }
        const attempt = proveExit();
        this.inFlight = attempt;
        void attempt.then((result) => {
            if (!this.isProven(result)) {
                this.clear(attempt);
            }
        }, () => this.clear(attempt));
        return attempt;
    }
    clear(attempt) {
        if (this.inFlight === attempt) {
            this.inFlight = null;
        }
    }
}
exports.RetryableProcessExitProof = RetryableProcessExitProof;
//# sourceMappingURL=retryable-process-exit-proof.js.map