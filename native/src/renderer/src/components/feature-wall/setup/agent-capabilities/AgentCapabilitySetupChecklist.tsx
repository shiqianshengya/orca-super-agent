import { Check } from 'lucide-react'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import type {
  OnboardingFeatureSetupId,
  OnboardingFeatureSetupSelection
} from '../../../onboarding/onboarding-feature-setup'
import { AgentCapabilityStatusNote, AgentCapabilityStatusPill } from './AgentCapabilityStatusBadges'
import { capabilityToggleLabel } from './agent-capability-setup-copy'
import { AGENT_CAPABILITY_SETUP_ROWS } from './agent-capability-setup-rows'
import type { AgentCapabilityInstallStatus } from './agent-capability-setup-status'

export function AgentCapabilitySetupChecklist(props: {
  value: OnboardingFeatureSetupSelection
  onChange: (value: OnboardingFeatureSetupSelection) => void
  installStatus: Record<OnboardingFeatureSetupId, AgentCapabilityInstallStatus>
  computerUseBlocked: boolean
  browserUseBlocked: boolean
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <section className="mt-6">
      <div className="grid gap-3 md:grid-cols-3">
        {AGENT_CAPABILITY_SETUP_ROWS.filter(
          (row) =>
            (!props.computerUseBlocked || row.id !== 'computerUse') &&
            (!props.browserUseBlocked || row.id !== 'browserUse')
        ).map((row) => {
          const selected = props.value[row.id]
          const installStatus = props.installStatus[row.id]
          return (
            <button
              key={row.id}
              type="button"
              role="checkbox"
              aria-checked={selected}
              aria-label={capabilityToggleLabel(selected, row.title, t)}
              className={cn(
                'flex min-h-24 flex-col rounded-lg border px-4 py-3.5 text-left transition-colors',
                'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                selected ? 'border-foreground/60 bg-accent' : 'border-border hover:bg-accent/60'
              )}
              onClick={() => props.onChange({ ...props.value, [row.id]: !selected })}
            >
              <span className="flex items-start justify-between gap-3">
                <span className="grid size-7 place-items-center rounded-md bg-muted text-foreground">
                  {row.icon}
                </span>
                <span className="flex items-center gap-2">
                  <AgentCapabilityStatusPill status={installStatus} />
                  {/* Why: an empty circle on an installed card reads as "not done"; show it only when it means something. */}
                  {selected || !installStatus.installed ? (
                    <span
                      aria-hidden
                      className={cn(
                        'flex size-5 items-center justify-center rounded-full border transition-colors',
                        selected
                          ? 'border-foreground bg-foreground text-background'
                          : 'border-border'
                      )}
                    >
                      {selected ? <Check className="size-3" strokeWidth={3} /> : null}
                    </span>
                  ) : null}
                </span>
              </span>
              <span className="mt-3 text-sm font-medium text-foreground">{row.title}</span>
              <span className="mt-1 text-xs leading-snug text-muted-foreground">
                {row.description}
              </span>
              <AgentCapabilityStatusNote status={installStatus} />
            </button>
          )
        })}
      </div>
    </section>
  )
}
