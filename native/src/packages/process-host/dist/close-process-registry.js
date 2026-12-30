"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.closeProcessRegistry = closeProcessRegistry;
async function closeProcessRegistry(input) {
    const errors = [];
    for (let attempt = 0; attempt < input.attempts && input.hasEntries(); attempt += 1) {
        await Promise.all([...input.entryIds()].map(async (id) => {
            try {
                await input.closeEntry(id);
            }
            catch (error) {
                errors.push(error);
            }
        }));
    }
    if (!input.hasEntries()) {
        return;
    }
    throw errors.length > 0
        ? new AggregateError(errors, input.failureMessage)
        : new Error(input.failureMessage);
}
//# sourceMappingURL=close-process-registry.js.map