import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const ownerPattern = /^[a-z0-9][a-z0-9-]{0,38}$/i;
const repoPattern = /^[a-z0-9._-]{1,100}$/i;
const repoUrl = (owner, name) => `https://github.com/${owner}/${name}`;

function identity(remote) {
  const match = /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([a-z\d-]+)\/([a-z\d._-]+)\/?$/i.exec(remote);
  if (!match) return null;
  return { owner: match[1], name: match[2].replace(/\.git$/i, '') };
}

export async function ensureGitHubRepo(config, { call = exec, stillNeeded = () => true } = {}) {
  const name = config.github?.repository;
  if (typeof name !== 'string' || !repoPattern.test(name) || ['.', '..'].includes(name) || name.startsWith('-')) {
    throw new Error('需要 GitHub 仓库，请先在项目配置中指定 github.repository。');
  }
  const options = {
    cwd: config.projectPath, timeout: 12000, windowsHide: true, maxBuffer: 96 * 1024,
    env: { ...process.env, GH_HOST: 'github.com', GH_PROMPT_DISABLED: '1' },
  };
  const binaries = { git: config.gitPath ?? 'git', gh: config.ghPath ?? 'gh' };
  const run = async (bin, args) => (await call(binaries[bin], args, options)).stdout.trim();
  let remotes;
  try { remotes = (await run('git', ['remote'])).split(/\r?\n/).filter(Boolean); }
  catch { throw new Error('无法读取项目的 Git remote，已暂停建仓。'); }
  const known = [];
  for (const remote of remotes) {
    const uri = await run('git', ['remote', 'get-url', '--', remote]).catch(() => '');
    const parsed = identity(uri);
    if (parsed) known.push(parsed);
  }
  if (known.length > 0) {
    const first = known[0];
    if (known.some((item) => repoUrl(item.owner, item.name).toLowerCase() !== repoUrl(first.owner, first.name).toLowerCase())) {
      throw new Error('项目配置了多个 GitHub 仓库，请确定本任务应使用哪一个。');
    }
    return { url: repoUrl(first.owner, first.name), source: 'remote' };
  }
  if (remotes.length > 0) throw new Error('项目已有其他 Git remote，请先明确是否另建 GitHub 仓库。');

  let owner;
  try { owner = await run('gh', ['api', '--hostname', 'github.com', 'user', '--jq', '.login']); }
  catch { throw new Error('需要创建 GitHub 仓库，但 GitHub CLI 账号未登录或无法连接。请完成登录后继续该任务。'); }
  if (!ownerPattern.test(owner)) throw new Error('无法确认当前 GitHub 账号。');
  if (config.github.owner && config.github.owner.toLowerCase() !== owner.toLowerCase()) {
    throw new Error('当前登录的 GitHub 账号和项目配置的仓库所有者不一致。');
  }
  const wanted = `${owner}/${name}`;
  const url = repoUrl(owner, name);
  const lookup = async () => {
    try {
      const body = JSON.parse(await run('gh', ['api', '--hostname', 'github.com', `repos/${wanted}`]));
      if (body.full_name?.toLowerCase() !== wanted.toLowerCase()) throw new Error('identity_mismatch');
      return body;
    } catch (error) {
      if (/\bHTTP 404\b/.test(String(error.stderr))) return null;
      throw new Error('无法核实 GitHub 上的仓库；请检查连接和账号权限。');
    }
  };
  const existing = await lookup();
  if (existing) {
    if (!existing.private) throw new Error('GitHub 上已有同名公开仓库，请明确目标仓库。');
    return { url, source: 'existing' };
  }
  if (!stillNeeded()) throw new Error('任务已更新或取消，已停止建仓。');
  try {
    await run('gh', ['repo', 'create', wanted, '--private']);
  } catch {
    const after = await lookup();
    if (!after?.private) throw new Error('GitHub 未能确认创建成功。请检查账号权限和仓库名称。');
    return { url, source: 'confirmed' };
  }
  return { url, source: 'created' };
}
