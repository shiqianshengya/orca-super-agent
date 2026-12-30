"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.PROCESS_EXIT_GRACE_MS = void 0;
exports.createPosixGroupTermination = createPosixGroupTermination;
const promises_1 = require("node:timers/promises");
const process_tree_termination_1 = require("./process-tree-termination");
// Bound waits for children that ignore TERM.
exports.PROCESS_EXIT_GRACE_MS = 2_000;
/** Only for children launched in an owned native POSIX group. Normal close preserves hook daemons. */
function createPosixGroupTermination(child, onTerminated, waitForGroup = false) {
    let stopping = false;
    let reported = false;
    let attempt;
    let grace;
    let resolveAttempt;
    const report = () => {
        if (reported) {
            return;
        }
        reported = true;
        clearTimeout(grace);
        onTerminated();
        resolveAttempt?.(true);
    };
    const absent = () => !child.pid || !(0, process_tree_termination_1.processGroupExists)(child.pid);
    return {
        stop() {
            if (attempt) {
                return attempt;
            }
            stopping = true;
            attempt = new Promise((resolve) => {
                resolveAttempt = resolve;
            });
            if (reported || absent()) {
                report();
                resolveAttempt?.(true);
                return attempt;
            }
            void (0, process_tree_termination_1.signalProcessTree)(child).catch(() => false);
            if (absent()) {
                report();
                return attempt;
            }
            // Close after TERM never cancels force unless the entire group is proven absent.
            grace = setTimeout(() => {
                void (0, process_tree_termination_1.forceTerminateProcessTree)(child)
                    .catch(() => false)
                    .then(async (verified) => {
                    if (verified) {
                        report();
                    }
                    else {
                        try {
                            child.kill('SIGKILL');
                        }
                        catch {
                            /* handle already closed */
                        }
                        if (waitForGroup && child.pid) {
                            // SIGKILL may still be pending on a busy host after the supervisor's proof deadline.
                            while (!reported && !(await (0, process_tree_termination_1.posixProcessGroupQuiet)(child.pid))) {
                                await (0, promises_1.setTimeout)(1_000);
                            }
                            report();
                        }
                    }
                    resolveAttempt?.(verified);
                });
            }, exports.PROCESS_EXIT_GRACE_MS);
            if (!waitForGroup) {
                grace.unref?.();
            }
            return attempt;
        },
        close() {
            if (!stopping || absent()) {
                report();
            }
        }
    };
}
//# sourceMappingURL=posix-group-termination.js.map