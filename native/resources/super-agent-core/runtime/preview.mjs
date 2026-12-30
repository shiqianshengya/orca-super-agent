import { createReadStream } from 'node:fs';
import { realpath, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
const contentTypes = new Map(Object.entries({
    '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
    '.json': 'application/json', '.webmanifest': 'application/manifest+json',
    '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
    '.webp': 'image/webp', '.gif': 'image/gif', '.avif': 'image/avif', '.ico': 'image/x-icon',
    '.woff2': 'font/woff2', '.woff': 'font/woff', '.glb': 'model/gltf-binary', '.gltf': 'model/gltf+json',
    '.bin': 'application/octet-stream', '.wasm': 'application/wasm', '.mp4': 'video/mp4',
    '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg',
}));
function inside(root, target) {
    const path = relative(root, target);
    return path !== '..' && !path.startsWith(`..${sep}`) && !isAbsolute(path);
}
export async function previewDirectory(worktree, folder) {
    if (isAbsolute(folder))
        throw new Error('预览目录需要是任务工作区内的相对路径。');
    const base = await realpath(worktree);
    const root = await realpath(resolve(base, folder));
    if (!inside(base, root) || !(await stat(root)).isDirectory()) {
        throw new Error('预览目录必须在当前任务工作区内。');
    }
    const page = await realpath(resolve(root, 'index.html'));
    if (!inside(root, page) || !(await stat(page)).isFile())
        throw new Error('预览目录需要可读取的 index.html。');
    return root;
}
export async function startStaticPreview(root, port, token) {
    const directory = await realpath(root);
    const server = createServer(async (request, response) => {
        if (request.headers.host !== `127.0.0.1:${server.address()?.port}`)
            return response.writeHead(403).end();
        if (!['GET', 'HEAD'].includes(request.method))
            return response.writeHead(405).end();
        try {
            const raw = decodeURIComponent(request.url.split('?')[0]);
            if (raw === `/.orca-preview/${token}`)
                return response.writeHead(204).end();
            if (!raw.startsWith('/') || raw.includes('\\') || raw.split('/').some((part) => part.startsWith('.'))) {
                return response.writeHead(404).end();
            }
            const path = raw.endsWith('/') ? `${raw}index.html` : raw;
            const type = contentTypes.get(extname(path).toLowerCase());
            if (!type)
                return response.writeHead(404).end();
            const file = await realpath(resolve(directory, `.${path}`));
            if (!inside(directory, file))
                return response.writeHead(404).end();
            const info = await stat(file);
            if (!info.isFile())
                return response.writeHead(404).end();
            response.writeHead(200, { 'Content-Type': type, 'Content-Length': info.size,
                'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store' });
            if (request.method === 'HEAD')
                return response.end();
            const stream = createReadStream(file);
            response.on('close', () => stream.destroy());
            stream.on('error', () => response.destroy());
            stream.pipe(response);
        }
        catch {
            response.writeHead(404).end();
        }
    });
    await new Promise((ready, reject) => {
        server.once('error', reject);
        server.listen(port, '127.0.0.1', ready);
    });
    return server;
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const [root, port, token, ttl] = process.argv.slice(2);
    try {
        const server = await startStaticPreview(root, Number(port), token);
        if (ttl)
            setTimeout(() => { server.close(); server.closeAllConnections(); }, Number(ttl)).unref();
        console.log(`ORCA_PREVIEW ${token} http://127.0.0.1:${server.address().port}/`);
    }
    catch (error) {
        console.error(`ORCA_PREVIEW_ERROR ${token} ${error.code ?? error.message}`);
        process.exitCode = 1;
    }
}
