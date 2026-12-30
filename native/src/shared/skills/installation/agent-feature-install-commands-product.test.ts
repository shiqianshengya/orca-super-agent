import { describe, expect, it } from 'vitest'
import {
  buildAgentFeatureSkillInstallArgs,
  buildAgentFeatureSkillInstallCommand
} from './agent-feature-install-commands'

describe('Legacy user-initiated WSL skill installation follows this product source', () => {
  it('keeps the exact pinned source and skill list on the product repository', () => {
    const commit = 'b42c86ff2d98567b8f0dbe48b093e63b5a6c57a2'
    const names = ['orca-cli', 'orca-computer-use', 'orchestration']
    const args = buildAgentFeatureSkillInstallArgs(names, { sourceCommit: commit })
    expect(args).toEqual([
      'skills@1.7.2',
      'add',
      `https://github.com/shiqianshengya/orca-super-agent/tree/${commit}`,
      '--skill',
      names[0],
      '--skill',
      names[1],
      '--skill',
      names[2],
      '--global'
    ])
    expect(
      buildAgentFeatureSkillInstallCommand(names, { sourceCommit: commit, global: false })
    ).toBe(`npx ${args.slice(0, -1).join(' ')}`)
  })
})
