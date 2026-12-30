import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { setAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import { fetchNudge } from '../nudges/nudge-campaign'
import {
  cachedRolloutConfig, loadCachedRolloutConfig,
  recordRolloutPayload, resetRolloutConfigForTests, setRolloutInstallId
} from './rollout-flags'
import { legacyJournalRetirementDeletes } from '../../native-chat/agent-session-journal/journal-legacy-retirement-rollout'
import { journalStoredOutputWritesForLaunch } from '../../native-chat/agent-session-journal/journal-stored-output-rollout'
import { journalTextTailWritesForLaunch } from '../../native-chat/agent-session-journal/journal-text-tail-rollout'

const fixture = vi.hoisted(() => ({
  profile: '', version: '1.4.291', sequence: 0, requests: [] as string[],
  response: {} as unknown
}))

// Only the Electron network boundary is a fixture. Real cache parsing, file I/O,
// retirement admission and journal launch functions are exercised.
vi.mock('electron', () => ({
  app: { getVersion: () => fixture.version },
  net: { fetch: async (url: string) => {
    fixture.requests.push(url)
    return new Response(JSON.stringify(fixture.response), { status: 200 })
  } }
}))
vi.mock('../../persistence/loading-store/user-data-path', () => ({
  getCanonicalUserDataPath: () => fixture.profile
}))

function restart(profile: string, version: string): void {
  fixture.profile = profile
  fixture.version = version
  resetRolloutConfigForTests()
  setRolloutInstallId('isolated-test-install-id')
  setAppEnvironment({
    getPath: () => profile, getAppPath: () => profile,
    getVersion: () => version, isPackaged: () => true,
    onWillQuit: () => {}, exit: () => {}, getAppMetrics: () => []
  })
}

const profileDirs: string[] = []
function freshProfile(): string {
  const profile = mkdtempSync(join(tmpdir(), 'orca-product-rollout-'))
  profileDirs.push(profile)
  return profile
}
afterEach(() => {
  resetRolloutConfigForTests()
  setRolloutInstallId(null)
  for (const profile of profileDirs.splice(0)) {
    // Only test-owned unique mkdtemp profiles, never userData or the checkout.
    const absolute = resolve(profile)
    if (dirname(absolute) !== resolve(tmpdir()) || !basename(absolute).startsWith('orca-product-rollout-')) {
      throw new Error('Unexpected product rollout test profile path')
    }
    rmSync(absolute, { recursive: true, force: true })
  }
})
function flags(state: 'on' | 'off' | 'default') {
  return {
    'legacy-journal-delete': { state, percent: 100 },
    'journal-stored-output-writes': { state },
    'journal-text-tail-writes': { state },
    'shared-codex-servers': { state, percent: 100 },
    'mac-menu-bar-helper': { state, percent: 100 }
  }
}
beforeEach(() => { fixture.requests.length = 0; fixture.response = {}; restart(freshProfile(), '1.4.291') })

it('never asks the upstream campaign or accepts its hostile rollout over existing off restrictions', async () => {
  const cachePath = join(fixture.profile, 'rollout-flags.json')
  const original = JSON.stringify(flags('off'))
  writeFileSync(cachePath, original, 'utf8')
  await loadCachedRolloutConfig()
  fixture.response = {
    id: 'unregistered-campaign', minVersion: '0.0.0', maxVersion: '99.0.0',
    rollout: { version: 1, flags: flags('on') }
  }
  const result = await fetchNudge()
  // Wait any original background persistence before comparing bytes.
  await recordRolloutPayload(null)
  expect.soft(fixture.requests).toEqual([])
  expect.soft(result).toBeNull()
  expect.soft(readFileSync(cachePath, 'utf8')).toBe(original)
  expect.soft(legacyJournalRetirementDeletes()).toBe(false)
  expect.soft(journalStoredOutputWritesForLaunch()).toBe(false)
  expect.soft(journalTextTailWritesForLaunch()).toBe(false)
})

it('keeps irreversible legacy deletion closed for saved upstream activation even across restart', async () => {
  const cachePath = join(fixture.profile, 'rollout-flags.json')
  writeFileSync(cachePath, JSON.stringify(flags('on')), 'utf8')
  const profile = fixture.profile
  for (const version of ['1.4.291', '1.4.291-rc.1']) {
    restart(profile, version)
    await loadCachedRolloutConfig()
    expect.soft(cachedRolloutConfig()?.['legacy-journal-delete']?.state).toBe('on')
    expect.soft(legacyJournalRetirementDeletes()).toBe(false)
  }
  expect(existsSync(cachePath)).toBe(true)
})

it('does not turn a previous off restriction into activation when provenance disappears or is corrupt', async () => {
  const versions = ['1.4.291', '1.4.291-rc.1']
  const cacheStates = [
    null, '{}', '{broken', JSON.stringify(flags('off')), JSON.stringify(flags('on')),
    JSON.stringify(flags('default')), JSON.stringify({ 'legacy-journal-delete': { state: 'on', percent: 100 } })
  ]
  let cases = 0
  for (const version of versions) {
    for (const data of cacheStates) {
      const profile = freshProfile()
      const cachePath = join(profile, 'rollout-flags.json')
      if (data !== null) writeFileSync(cachePath, data, 'utf8')
      restart(profile, version)
      await loadCachedRolloutConfig()
      expect.soft(legacyJournalRetirementDeletes()).toBe(false)
      expect.soft(journalStoredOutputWritesForLaunch()).toBe(false)
      expect.soft(journalTextTailWritesForLaunch()).toBe(false)
      if (data !== null) expect.soft(readFileSync(cachePath, 'utf8')).toBe(data)
      else expect.soft(existsSync(cachePath)).toBe(false)
      // Recreate the production module state over the same actual file.
      restart(profile, version)
      await loadCachedRolloutConfig()
      expect.soft(legacyJournalRetirementDeletes()).toBe(false)
      expect.soft(journalStoredOutputWritesForLaunch()).toBe(false)
      expect.soft(journalTextTailWritesForLaunch()).toBe(false)
      cases++
    }
  }
  expect(cases).toBe(14)
})
