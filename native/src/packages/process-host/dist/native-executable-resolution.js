"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.nativeExecutableResolver = exports.NativeExecutableResolver = void 0;
const node_fs_1 = require("node:fs");
const promises_1 = require("node:fs/promises");
const node_path_1 = require("node:path");
const NATIVE_LOOKUP = Symbol('native lookup required');
function stamp(stats) {
    return [stats.dev, stats.ino, stats.size, stats.mtimeMs, stats.ctimeMs, stats.mode].join(':');
}
function statFailure(error) {
    return error &&
        typeof error === 'object' &&
        'code' in error &&
        (error.code === 'ENOENT' || error.code === 'ENOTDIR')
        ? null
        : NATIVE_LOOKUP;
}
function probeSync(file) {
    let stats;
    try {
        stats = (0, node_fs_1.statSync)(file);
    }
    catch (error) {
        return statFailure(error);
    }
    if (!stats.isFile()) {
        return NATIVE_LOOKUP;
    }
    try {
        (0, node_fs_1.accessSync)(file, node_fs_1.constants.X_OK);
        return stamp(stats);
    }
    catch {
        return NATIVE_LOOKUP;
    }
}
async function probeAsync(file) {
    let stats;
    try {
        stats = await (0, promises_1.stat)(file);
    }
    catch (error) {
        return statFailure(error);
    }
    if (!stats.isFile()) {
        return NATIVE_LOOKUP;
    }
    try {
        await (0, promises_1.access)(file, node_fs_1.constants.X_OK);
        return stamp(stats);
    }
    catch {
        return NATIVE_LOOKUP;
    }
}
/** Candidates are not proof of a runnable program; native spawning decides that. */
class NativeExecutableResolver {
    platform;
    now;
    entries = new Map();
    pending = new Map();
    constructor(platform = process.platform, now = () => performance.now()) {
        this.platform = platform;
        this.now = now;
    }
    key(program, env) {
        const path = env.PATH;
        return this.platform === 'darwin' &&
            program.length > 0 &&
            !program.includes('/') &&
            !program.includes('\0') &&
            typeof path === 'string' &&
            path.length > 0 &&
            path.split(':').every((entry) => node_path_1.posix.isAbsolute(entry))
            ? JSON.stringify([program, path])
            : null;
    }
    store(key, entry) {
        if (!this.entries.has(key) && this.entries.size >= 512) {
            const oldest = this.entries.keys().next().value;
            if (oldest !== undefined) {
                this.entries.delete(oldest);
            }
        }
        this.entries.set(key, entry);
    }
    *lookup(program, path, key) {
        const native = { program, file: program };
        if (key === null) {
            return native;
        }
        let previous = this.entries.get(key);
        if (previous && previous.expiresAt <= this.now()) {
            this.entries.delete(key);
            previous = undefined;
        }
        if (previous?.file === null) {
            return native;
        }
        if (previous?.file) {
            const validated = yield previous.file;
            if (this.entries.get(key) !== previous || previous.file === null) {
                return native;
            }
            if (validated === previous.stamp) {
                return { program, file: previous.file, key, entry: previous };
            }
            this.entries.delete(key);
            previous = undefined;
        }
        for (const directory of path.split(':')) {
            // Normalizing '..' would change discovery through symlinked PATH directories.
            const file = `${directory}/${program}`;
            const found = yield file;
            if (found === NATIVE_LOOKUP) {
                return native;
            }
            if (found !== null) {
                // An overlapping lookup or failed launch may already have replaced this selection.
                if (this.entries.get(key) !== previous) {
                    return native;
                }
                const entry = { file, stamp: found, expiresAt: this.now() + 30_000 };
                this.store(key, entry);
                return { program, file, key, entry };
            }
        }
        if (this.entries.get(key) === previous) {
            this.entries.delete(key);
        }
        return native;
    }
    resolve(program, env = process.env) {
        const walk = this.lookup(program, env.PATH, this.key(program, env));
        let step = walk.next();
        while (!step.done) {
            step = walk.next(probeSync(step.value));
        }
        return step.value;
    }
    resolveAsync(program, env = process.env) {
        const key = this.key(program, env);
        const path = env.PATH;
        if (key !== null) {
            const pending = this.pending.get(key);
            if (pending) {
                return pending;
            }
        }
        const lookup = async () => {
            const walk = this.lookup(program, path, key);
            let step = walk.next();
            while (!step.done) {
                step = walk.next(await probeAsync(step.value));
            }
            return step.value;
        };
        const result = lookup();
        if (key !== null) {
            if (this.pending.size >= 512) {
                const oldest = this.pending.keys().next().value;
                if (oldest !== undefined) {
                    this.pending.delete(oldest);
                }
            }
            this.pending.set(key, result);
            const cleanup = () => {
                if (this.pending.get(key) === result) {
                    this.pending.delete(key);
                }
            };
            void result.then(cleanup, cleanup);
        }
        return result;
    }
    file(selection, env = process.env) {
        const { key, entry } = selection;
        return key &&
            entry &&
            (key !== JSON.stringify([selection.program, env.PATH]) ||
                entry.expiresAt <= this.now() ||
                this.entries.get(key) !== entry ||
                entry.file === null)
            ? selection.program
            : selection.file;
    }
    nativeFallbackStarted(selection) {
        if (selection.key && this.entries.get(selection.key) === selection.entry && selection.entry) {
            selection.entry.file = null;
        }
    }
}
exports.NativeExecutableResolver = NativeExecutableResolver;
exports.nativeExecutableResolver = new NativeExecutableResolver();
//# sourceMappingURL=native-executable-resolution.js.map