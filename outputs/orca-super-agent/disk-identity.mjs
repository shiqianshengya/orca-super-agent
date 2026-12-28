import { closeSync, constants, fstatSync, openSync, realpathSync, statSync } from 'node:fs';
import { normalize } from 'node:path';
// Windows Node 22 path stat can report dev=0 for a file whose descriptor has
// the actual volume serial. Never drop the volume or recognize an old unknown
// volume as an alias: an unprovable old scope must stay frozen.
export function diskCoordinates(path, kind) {
    const real = realpathSync(path);
    const acceptable = (s) => s.ino !== 0n && (kind === 'file' ? s.isFile() : s.isDirectory());
    const bad = () => { throw Error('无法确认原文件或目录身份，保持冻结。'); };
    const before = statSync(real, { bigint: true });
    if (!acceptable(before))
        return bad();
    const fd = openSync(real, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
    try {
        const bound = fstatSync(fd, { bigint: true }), after = statSync(real, { bigint: true });
        const matches = (s) => acceptable(s) && s.ino === bound.ino && s.birthtimeNs === bound.birthtimeNs &&
            (s.dev === bound.dev || (process.platform === 'win32' && s.dev === 0n));
        if (!acceptable(bound) || (process.platform === 'win32' && bound.dev === 0n) || !matches(before) || !matches(after) || realpathSync(path) !== real)
            return bad();
        const name = normalize(real);
        return [process.platform === 'win32' ? name.toLowerCase() : name, String(bound.dev), String(bound.ino), String(bound.birthtimeNs)];
    }
    finally {
        closeSync(fd);
    }
}
