import { Buffer } from 'node:buffer';
export declare function createOutputSink(maxBytes: number, outputCapture?: 'head' | 'tail'): {
    write: (chunk: Buffer | string) => void;
    buffer: () => Buffer;
    text: () => string;
    truncated: () => boolean;
};
//# sourceMappingURL=bounded-output-sink.d.ts.map