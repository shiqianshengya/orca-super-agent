"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.GrowingByteBuffer = void 0;
class GrowingByteBuffer {
    storage = Buffer.alloc(0);
    // Live bytes are storage[start, start + length); the head offset keeps prefix discards O(1).
    start = 0;
    length = 0;
    get byteLength() {
        return this.length;
    }
    append(bytes) {
        if (bytes.byteLength === 0) {
            return;
        }
        const required = this.length + bytes.byteLength;
        if (this.start + required > this.storage.byteLength) {
            this.reclaimHeadRoom(required);
        }
        const source = Buffer.isBuffer(bytes)
            ? bytes
            : Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        source.copy(this.storage, this.start + this.length);
        this.length = required;
    }
    appendRetainedSuffix(bytes, maxBytes) {
        if (!Number.isSafeInteger(maxBytes) || maxBytes < 0) {
            throw new RangeError('Retained suffix limit must be a non-negative safe integer');
        }
        if (maxBytes === 0) {
            this.clear();
            return;
        }
        const source = Buffer.isBuffer(bytes)
            ? bytes
            : Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        if (source.byteLength >= maxBytes) {
            this.storage = Buffer.from(source.subarray(source.byteLength - maxBytes));
            this.start = 0;
            this.length = maxBytes;
            return;
        }
        this.retainSuffix(maxBytes - source.byteLength);
        this.append(source);
    }
    indexOfByte(value, byteOffset = 0) {
        return this.storage.subarray(this.start, this.start + this.length).indexOf(value, byteOffset);
    }
    takePrefixString(byteLength, encoding = 'utf8') {
        if (!Number.isSafeInteger(byteLength) || byteLength < 0 || byteLength > this.length) {
            throw new RangeError('Prefix length exceeds retained bytes');
        }
        const value = this.storage.toString(encoding, this.start, this.start + byteLength);
        this.discardPrefix(byteLength);
        return value;
    }
    discardPrefix(byteLength) {
        if (!Number.isSafeInteger(byteLength) || byteLength < 0 || byteLength > this.length) {
            throw new RangeError('Prefix length exceeds retained bytes');
        }
        this.start += byteLength;
        this.length -= byteLength;
        if (this.length === 0) {
            this.start = 0;
        }
    }
    retainSuffix(maxBytes) {
        if (!Number.isSafeInteger(maxBytes) || maxBytes < 0) {
            throw new RangeError('Suffix limit must be a non-negative safe integer');
        }
        if (this.length <= maxBytes) {
            return;
        }
        this.start += this.length - maxBytes;
        this.length = maxBytes;
        if (this.length === 0) {
            this.start = 0;
        }
    }
    toString(encoding = 'utf8') {
        return this.storage.toString(encoding, this.start, this.start + this.length);
    }
    toBuffer() {
        return Buffer.from(this.storage.subarray(this.start, this.start + this.length));
    }
    takeString(encoding = 'utf8') {
        const value = this.toString(encoding);
        this.clear();
        return value;
    }
    // Returns a view over the released storage, not a copy; the buffer never writes to it again.
    takeBuffer() {
        const value = this.storage.subarray(this.start, this.start + this.length);
        this.clear();
        return value;
    }
    clear() {
        this.storage = Buffer.alloc(0);
        this.start = 0;
        this.length = 0;
    }
    reclaimHeadRoom(required) {
        if (required * 2 <= this.storage.byteLength) {
            this.storage.copy(this.storage, 0, this.start, this.start + this.length);
        }
        else {
            const capacity = Math.max(required, Math.max(256, this.storage.byteLength * 2));
            const next = Buffer.allocUnsafe(capacity);
            this.storage.copy(next, 0, this.start, this.start + this.length);
            this.storage = next;
        }
        this.start = 0;
    }
}
exports.GrowingByteBuffer = GrowingByteBuffer;
//# sourceMappingURL=growing-byte-buffer.js.map