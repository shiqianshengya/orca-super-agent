import { afterEach, describe, expect, it } from 'vitest'
import bundled from './agent-cli-model-requirements.json'
import { modelsNeedingCliUpdate, readModelsNeedingCliUpdate } from './agent-cli-model-requirements'
import { setMainHttpClient } from '../network/http-client'
import { AGENT_CLI_UPDATE_AGENTS } from '../../shared/agent-launch/installation/agent-cli-update'

const compareCore = (a: string, b: string): number => {
  const aParts = a.split('.').map(Number)
  const bParts = b.split('.').map(Number)
  for (let i = 0; i < 3; i++) {
    if (aParts[i] !== bParts[i]) return aParts[i] - bParts[i]
  }
  return 0
}

afterEach(() => setMainHttpClient(null))

describe('packaged model CLI requirement contract', () => {
  it('never consults mutable upstream and returns the immutable shipped hint only', async () => {
    const fetched: string[] = []
    const upstream = { models: [{ agent: 'codex', id: 'not-in-build', name: 'Not in build', minVersion: '0.1.0' }] }
    setMainHttpClient({
      fetch: async (url) => {
        fetched.push(url)
        return new Response(JSON.stringify(upstream), { status: 200 })
      },
      proxySession: () => null
    })
    const expected = bundled.models
      .filter((model) => model.agent === 'codex')
      .map(({ id, name, minVersion }) => ({ id, name, minVersion }))
    const actual = await readModelsNeedingCliUpdate('codex', '0.0.0', '99.0.0')
    expect.soft(fetched).toEqual([])
    expect.soft(actual).toEqual(expected)
    expect.soft(actual.some((model) => model.id === 'not-in-build')).toBe(false)
  })

  it('returns exactly the shipped threshold crossings across provider and version pairs', () => {
    const releases = [
      '0.0.0', '0.155.0', '0.156.1', '0.165.0', '0.169.1',
      '2.1.279', '2.1.280', '2.1.284', '2.1.293', '2.1.321', '99.0.0'
    ]
    let points = 0
    for (const agent of AGENT_CLI_UPDATE_AGENTS) {
      for (const installed of releases) {
        for (const latest of releases) {
          const expected = bundled.models
            .filter((model) =>
              model.agent === agent &&
              compareCore(installed, model.minVersion) < 0 &&
              compareCore(latest, model.minVersion) >= 0
            )
            .map(({ id, name, minVersion }) => ({ id, name, minVersion }))
          expect(modelsNeedingCliUpdate(bundled, agent, installed, latest)).toEqual(expected)
          points++
        }
      }
    }
    expect(points).toBe(AGENT_CLI_UPDATE_AGENTS.length * releases.length ** 2)
  })

  it('does not imply support when installed or latest CLI version is unknown', () => {
    const invalid = ['', 'invalid', 'unknown', '6.3 Astra', '1.2', '1.2.3.4']
    for (const agent of AGENT_CLI_UPDATE_AGENTS) {
      for (const version of invalid) {
        expect(modelsNeedingCliUpdate(bundled, agent, '0.0.0', version)).toEqual([])
        expect(modelsNeedingCliUpdate(bundled, agent, version, '99.0.0')).toEqual([])
      }
    }
  })
})
