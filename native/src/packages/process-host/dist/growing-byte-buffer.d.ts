export declare class GrowingByteBuffer {
    private storage;
    private start;
    private length;
    get byteLength(): number;
    append(bytes: Buffer | Uint8Array): void;
    appendRetainedSuffix(bytes: Buffer | Uint8Array, maxBytes: number): void;
    indexOfByte(value: number, byteOffset?: number): number;
    takePrefixString(byteLength: number, encoding?: BufferEncoding): string;
    discardPrefix(byteLength: number): void;
    retainSuffix(maxBytes: number): void;
    toString(encoding?: BufferEncoding): string;
    toBuffer(): Buffer;
    takeString(encoding?: BufferEncoding): string;
    takeBuffer(): Buffer;
    clear(): void;
    private reclaimHeadRoom;
}
//# sourceMappingURL=growing-byte-buffer.d.ts.map