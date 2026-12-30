// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AgentCapabilitySetupChecklist } from './AgentCapabilitySetupChecklist'
import type { AgentCapabilityInstallStatus } from './agent-capability-setup-status'

const { translate } = vi.hoisted(() => ({
  translate: (_key: string, text: string, vars?: { title: string }) =>
    vars ? text.replace('{{title}}', vars.title) : text
}))
vi.mock('@/i18n/i18n', () => ({ translate }))
vi.mock('@/i18n/use-translate', () => ({ useTranslate: () => translate }))

const installed: AgentCapabilityInstallStatus = {
  installed: true,
  tone: 'ready',
  label: 'Installed'
}
const missing: AgentCapabilityInstallStatus = { tone: 'pending', label: 'Not installed' }
const status = {
  browserUse: missing,
  computerUse: missing,
  orchestration: installed,
  linearTickets: missing
}
const value = { browserUse: true, computerUse: false, orchestration: false, linearTickets: false }

afterEach(cleanup)
describe('existing skill selection is supplement-only', () => {
  it('preserves installed card state and toggles only the selected skill operation', () => {
    const change = vi.fn()
    render(
      <AgentCapabilitySetupChecklist
        value={value}
        onChange={change}
        installStatus={status}
        computerUseBlocked={false}
        browserUseBlocked={false}
      />
    )
    const installedCard = screen.getByRole('checkbox', {
      name: 'Include Agent Orchestration in this installation'
    })
    expect(installedCard.getAttribute('aria-checked')).toBe('false')
    expect(installedCard.textContent).toContain('Installed')
    fireEvent.click(
      screen.getByRole('checkbox', { name: 'Exclude Agent Browser Use from this installation' })
    )
    expect(change).toHaveBeenCalledExactlyOnceWith({ ...value, browserUse: false })
    expect(installedCard.textContent).toContain('Installed')
  })
  it('does not expose a policy-blocked capability card', () => {
    render(
      <AgentCapabilitySetupChecklist
        value={value}
        onChange={vi.fn()}
        installStatus={status}
        computerUseBlocked={true}
        browserUseBlocked={true}
      />
    )
    expect(screen.getAllByRole('checkbox')).toHaveLength(1)
    expect(
      screen.getByRole('checkbox', { name: 'Include Agent Orchestration in this installation' })
    ).toBeTruthy()
  })
})
