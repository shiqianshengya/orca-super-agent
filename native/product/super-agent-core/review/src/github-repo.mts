import { execFile, type ExecFileOptions } from 'node:child_process';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const ownerPattern = /^[a-z0-9][a-z0-9-]{0,38}$/i;
const repoPattern = /^[a-z0-9._-]{1,100}$/i;
const repoUrl = (owner:string, name:string) => `https://github.com/${owner}/${name}`;

function identity(remote:string) {
  const match = /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([a-z\d-]+)\/([a-z\d._-]+)\/?$/i.exec(remote);
  if (!match) return null;
  return { owner: match[1]!, name: match[2]!.replace(/\.git$/i, '') };
}

export interface GitHubRepoConfig {
  projectPath:string;
  github?:{repository?:string|undefined;owner?:string|undefined}|undefined;
  gitPath?:string;
  ghPath?:string;
}
type GitHubCall=(binary:string,args:string[],options:ExecFileOptions)=>Promise<{stdout:string}>;
export interface GitHubRepoOptions {
  call?:GitHubCall;
  stillNeeded?:()=>boolean;
  issueCreate?:(wanted:string,create:()=>Promise<string>)=>unknown|Promise<unknown>;
  pending?:string|undefined;
  acknowledge?:boolean|undefined;
}
type RepositoryIdentity={full_name?:string;private?:boolean};
export async function ensureGitHubRepo(config:GitHubRepoConfig, { call = exec, stillNeeded = () => true, issueCreate, pending, acknowledge }:GitHubRepoOptions = {}) {
  const name = config.github?.repository;
  if (typeof name !== 'string' || !repoPattern.test(name) || ['.', '..'].includes(name) || name.startsWith('-')) {
    throw new Error('需要 GitHub 仓库，请先在项目配置中指定 github.repository。');
  }
  const options = {
    cwd: config.projectPath, timeout: 12000, windowsHide: true, maxBuffer: 96 * 1024,
    env: { ...process.env, GH_HOST: 'github.com', GH_PROMPT_DISABLED: '1' },
  };
  const binaries = { git: config.gitPath ?? 'git', gh: config.ghPath ?? 'gh' };
  const run = async (bin:keyof typeof binaries, args:string[]) => (await call(binaries[bin], args, options)).stdout.trim();
  let remotes;
  try { remotes = (await run('git', ['remote'])).split(/\r?\n/).filter(Boolean); }
  catch { throw new Error('无法读取项目的 Git remote，已暂停建仓。'); }
  const known = [];
  for (const remote of remotes) {
    const uri = await run('git', ['remote', 'get-url', '--', remote]).catch(() => '');
    const parsed = identity(uri);
    if (parsed) known.push(parsed);
  }
  if (pending && remotes.length) throw new Error('建仓结果未知，原项目 remote 已变化，需核对原请求。');
  if (known.length > 0) {
    const first = known[0]!;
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
  if (config.github!.owner && config.github!.owner.toLowerCase() !== owner.toLowerCase()) {
    throw new Error('当前登录的 GitHub 账号和项目配置的仓库所有者不一致。');
  }
  const wanted = `${owner}/${name}`;
  if (pending && pending !== wanted) throw new Error('建仓结果未知，账号或目标已变化，需核对原请求。');
  const url = repoUrl(owner, name);
  const lookup = async () => {
    try {
      const body:RepositoryIdentity = JSON.parse(await run('gh', ['api', '--hostname', 'github.com', `repos/${wanted}`]));
      if (body.full_name?.toLowerCase() !== wanted.toLowerCase()) throw new Error('identity_mismatch');
      return body;
    } catch (error) {
      if (/\bHTTP 404\b/.test(String((error as {stderr?:unknown}).stderr))) return null;
      throw new Error('无法核实 GitHub 上的仓库；请检查连接和账号权限。');
    }
  };
  const existing = await lookup();
  if (existing) {
    if (!existing.private) throw new Error('GitHub 上已有同名公开仓库，请明确目标仓库。');
    if (pending && !acknowledge) throw new Error('同名私有仓库已存在，无法确定是否由本请求创建。');
    return { url, source: pending ? 'acknowledged' : 'existing' };
  }
  if (pending) throw new Error('建仓结果未知，未取得目标回执，需人工对账，禁止重发。');
  if (!stillNeeded()) throw new Error('任务已更新或取消，已停止建仓。');
  try {
    const create = () => run('gh', ['repo', 'create', wanted, '--private']);
    await (issueCreate ? issueCreate(wanted, create) : create());
  } catch {
    const after = await lookup();
    if (!after?.private) throw new Error('GitHub 未能确认创建成功。请检查账号权限和仓库名称。');
    if (issueCreate) throw new Error('创建应答丢失，仅凭同名私有仓库无法确认本次请求。');
    return { url, source: 'confirmed' };
  }
  return { url, source: 'created' };
}
