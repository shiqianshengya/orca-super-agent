# Evolution Agent: local, guarded feedback and strategy observations

This is an opt-in TypeScript feature of the existing dispatcher/controller.
It is not a new model provider, executor, autonomous signer, release workflow,
or product updater. The current implementation makes no independent authority
claim about real remote Worker execution, receipt authenticity, or production
installation. The existing core still decides and executes tasks.

## Enable only within a selected project

Set the following bounded local project configuration if you want the
controller to collect evidence. The default is disabled. Do not modify signing,
trusted channels, model permissions, approval rules, or update source to enable it.

```json
{
  "evolution": {
    "enabled": true,
    "batchSize": 32,
    "maxFacts": 4096,
    "minSignals": 3,
    "proposalsPerDay": 2,
    "maxTickMs": 20
  }
}
```

An existing controller/Watchdog-owned controller tick processes only a small
batch of original event rows in its own SQLite transaction. It never executes
a Worker or model call. It records fixed event categories, original sequence,
hash of evidence, local hashed task/operation references, classification
and observation timestamp; raw prompts, model content, credentials, logs,
paths and screens are not copied. Unknown outcomes remain unknown. Multiple
observations of one original operation do not constitute recurring separate
incidents. Capacity exhaustion pauses further fact collection rather than
discarding or inventing history. The cursor anchors the original source
boundary and blocks on change; it is not cryptographic proof of every original
historical record or a registered native provider.

Inspect the read-only projection with the existing CLI:

```powershell
node agent.mjs evolution status --config project.json --json
node agent.mjs insights --config project.json --json
```

The status contains the actual current routing policy revision, local cursor,
source lag, bounded proposal summaries, observed versions, and any recorded
signed study observation that still matches the actual current policy. It does
not grant a capability. Empty, stale, or blocked evidence is not activation.

## Independent learning / policy evaluation

The observer generates bounded suggestions to review receipt handling,
workflows, routing, or self-repair. A suggestion is not a command, approval,
paid call, or repository mutation; no worker-provided executable data is used.

Do not bypass the existing Study and policy machinery. The existing
`policy pilot <revision> <signed-study.json>` path independently validates
its configured signature, scope, worker pool, fixed held-out projects and
evidence, success/safety and cost constraints, then changes the actual policy
with the original CAS. Only after that committed result does the private
Study flow append minimal metadata identifying the signed evaluation.
A local proposal is linked only when one matching unexpired routing-review
proposal exists at the same prior policy revision. This metadata is not an
authorization or a second version activation. If the metadata append fails
after a successful original CAS, report that observation unknown and do not
retry the original promotion.

The existing policy rollback path stays authoritative. A reverted revision
is displayed as retired; an old evaluation cannot re-enable it. The
Evolution observer cannot modify the governance/approval, memory or network
authority, evaluation standard, model budget, signer, update source,
or running binaries.

The existing self-heal workflow remains separate: owner-controlled
profiles, isolated worktree, actual regression/property tests, independent
review and manual approval of candidate code. The observer cannot invoke
self-heal, merge or release. Production native enrollment, external Worker
and model/desktop acceptance, actual install/signing, cross-project learning
and self-updates remain separately gated and unverified here.