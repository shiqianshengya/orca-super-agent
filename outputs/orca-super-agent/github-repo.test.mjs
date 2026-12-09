import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ensureGitHubRepo } from './github-repo.mjs';

const config = { projectPath: '.', github: { repository: 'fixture' } };
const output = (stdout) => ({ stdout });
const missing = () => Object.assign(new Error('Absent'), { stderr: 'HTTP 404' });

test('an existing GitHub remote is reused with no write or login call', async () => {
  const result = await ensureGitHubRepo(config, {
    call: async (bin, args) => {
      assert.equal(bin, 'git');
      return output(args.length === 1 ? 'origin' : 'git@github.com:fixture-owner/fixture.git');
    },
  });
  assert.deepEqual(result, { url: 'https://github.com/fixture-owner/fixture', source: 'remote' });
});

test('missing repo is created privately without source or push flags', async () => {
  const created = [];
  const devConfig = { ...config, gitPath: 'isolated git', ghPath: 'isolated gh' };
  const opts = {
    call: async (bin, args) => {
      if (bin === devConfig.gitPath) return output('');
      assert.equal(bin, devConfig.ghPath);
      if (args[0] === 'api' && args.includes('user')) return output('fixture-owner');
      if (args[0] === 'api' && !created.length) throw missing();
      if (args[0] === 'api') return output(JSON.stringify({ full_name: 'fixture-owner/fixture', private: true }));
      created.push(args);
      return output('created');
    },
  };
  const first = await ensureGitHubRepo(devConfig, opts);
  assert.equal(first.source, 'created');
  const restarted = await ensureGitHubRepo(devConfig, opts);
  assert.equal(restarted.source, 'existing');
  assert.deepEqual(created, [['repo', 'create', 'fixture-owner/fixture', '--private']]);
});

test('a no-login state, pre-existing public repo, and cancelled task cannot create', async () => {
  const prompt = async (mode) => ensureGitHubRepo(config, {
    stillNeeded: () => mode !== 'cancelled',
    call: async (bin, args) => {
      if (bin === 'git') return output('');
      if (args[0] === 'api' && args.includes('user')) {
        if (mode === 'auth') throw new Error('No credentials');
        return output('fixture-owner');
      }
      if (args[0] === 'api' && mode === 'public') {
        return output(JSON.stringify({ full_name: 'fixture-owner/fixture', private: false }));
      }
      assert.equal(args[0], 'api');
      throw missing();
    },
  });
  await assert.rejects(prompt('auth'), /未登录/);
  await assert.rejects(prompt('public'), /公开仓库/);
  await assert.rejects(prompt('cancelled'), /取消/);
});
