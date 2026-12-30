"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.cancelProcessAcquisition = cancelProcessAcquisition;
async function cancelProcessAcquisition(input) {
    input.cancel();
    const connectionBeforeFinish = input.connection();
    if (connectionBeforeFinish) {
        if ((await connectionBeforeFinish.close()) !== true) {
            return false;
        }
    }
    await input.finished;
    if (input.exitProven()) {
        return true;
    }
    const connectionAfterFinish = input.connection();
    if (!connectionAfterFinish || connectionAfterFinish === connectionBeforeFinish) {
        return true;
    }
    return (await connectionAfterFinish.close()) === true;
}
//# sourceMappingURL=cancel-process-acquisition.js.map