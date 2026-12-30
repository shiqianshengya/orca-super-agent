"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.createOutputSink = createOutputSink;
const node_buffer_1 = require("node:buffer");
const growing_byte_buffer_1 = require("./growing-byte-buffer");
// setEncoding streams emit strings; accepting them avoids exceptions in data handlers.
function createOutputSink(maxBytes, outputCapture = 'head') {
    const chunks = [];
    const tail = outputCapture === 'tail' ? new growing_byte_buffer_1.GrowingByteBuffer() : undefined;
    let bytes = 0;
    const buffer = () => tail
        ? tail.toBuffer()
        : chunks.length === 0
            ? node_buffer_1.Buffer.alloc(0)
            : chunks.length === 1
                ? chunks[0]
                : node_buffer_1.Buffer.concat(chunks);
    return {
        buffer,
        write(raw) {
            const chunk = node_buffer_1.Buffer.isBuffer(raw) ? raw : node_buffer_1.Buffer.from(raw);
            const remaining = maxBytes - bytes;
            bytes += chunk.length;
            if (tail) {
                tail.appendRetainedSuffix(chunk, maxBytes);
                return;
            }
            if (remaining <= 0) {
                return;
            }
            chunks.push(chunk.length > remaining ? chunk.subarray(0, remaining) : chunk);
        },
        text: () => tail?.toString() ?? buffer().toString('utf8'),
        // Truncated JSONL can still parse as a valid, incomplete result.
        truncated: () => bytes > maxBytes
    };
}
//# sourceMappingURL=bounded-output-sink.js.map