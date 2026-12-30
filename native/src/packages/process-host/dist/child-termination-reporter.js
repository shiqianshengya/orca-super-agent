"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.createChildTerminationReporter = createChildTerminationReporter;
function createChildTerminationReporter(callback, secondary) {
    let reported = false;
    const report = () => {
        if (reported) {
            return;
        }
        reported = true;
        callback?.();
        secondary?.();
    };
    return { report, reportIf: (confirmed) => (confirmed ? report() : undefined) };
}
//# sourceMappingURL=child-termination-reporter.js.map