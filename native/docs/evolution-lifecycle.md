# Evolution L3/L4 (next-version isolated source)

This extends the existing opt-in `evolution` observer. It never grants a new
executor, model call, network, signer, install, merge or publication permission.

## L3 — actual local repair candidate lifecycle

Set `evolution.enabled` and `evolution.repairLifecycle` to true in the local
owner-controlled project settings to **observe** the existing self-heal path.
This does not enable `selfHeal`, add an adapter, or start a repair. The original
configured repair path still reproduces the original failure in an isolated
Git worktree, applies only a candidate patch to allowlisted existing source,
runs targeted, regression and optional owner-supplied property tests, and
records the original independent-family adapter review and approval card.
The original owner/maintainer approval remains manual; an adapter review
is not formally enrolled independent trust.

After the actual original event and card transaction committed, the same
still-current Controller grant may append a scoped immutable L3 observation.
The candidate records hashes of the exact base, staged tree, patch, actual
baseline, targeted/regression tests, test profile, local adapter review, and
optional property counterexample. No raw test logs, source paths, credentials,
review text or model response are copied into this ledger. The original
existing self-heal evidence directory remains the source of the raw evidence.

Identical candidate observations are deduplicated; missing or changed original
event bytes block the displayed evidence. Unknown outcomes and cleanup failure
do not become a successful candidate. Only a unique prior matching same-failure
key, base commit, unexpired proposal and actual policy revision can associate
a candidate with a repair proposal; otherwise it remains unlinked. The ledger
never runs a repair again or applies a patch. The candidate status is
`property-validated-awaiting-owner`, `tests-validated-awaiting-owner`, or
`blocked-observation`. A local review is explicitly reported as
`local-adapter-observed-not-formally-enrolled`.

Run the existing `node agent.mjs evolution status --config project.json --json`
to see the scoped read-only view. A proposal or local candidate is not a
production activation, owner approval or external receipt.

## L4 — offline reviewed plan, not an updater

The separate optional `evolution.upgrade` settings are disabled by default.
Only an owner-provisioned trust configuration containing current local version
and commit and two **distinct independently enrolled** Ed25519 public-key
pins could validate a plan. The module never creates/enrolls a signing key.
The existing guarded `deploy` and `network_publish` policy must remain enforced-manual
and have a real current policy fingerprint; a denial fails closed. No external
file is downloaded and no executable is opened or started.

`node agent.mjs evolution verify-upgrade <candidate-dir> <signed-envelope.json> --config project.json --json`

The exact signed manifest binds the project repository, Windows x64 target,
increasing version, original base, candidate commit/tree, current policy
fingerprint, expiry, and every relative file path, length and SHA256 digest.
The publisher signs the exact manifest; the distinct reviewer signs its digest
and the publisher signature digest. Exact local test/review evidence files
(`evidence/tests.json` and `evidence/review.json`) must be present and bound
to signed hashes. Unknown files, links, path escape, duplicate paths, oversized
inputs, changed bytes, stale version/expiry, unknown keys or signature mismatch
block. This bounded plan verifier caps each file at 16 MiB, aggregate at 64 MiB, so it is not a full-size installer verifier. Verification has bounded directory walking and reads a single handle
through exact bytes and EOF. This is an observation of local bytes, not an OS
file lease, source-tree build proof or independently verified product installer.

Even a successful `verified-manifest-plan-only` always says
`canInstall:false`, `canPublish:false`, `authority:none` and
`authenticode:not-verified`. Independent actual source/test receipt verification,
formal Windows installer signing/identity and verification, actual original
owner authorization, rollback and real install acceptance remain separate gates.
Temporary test keys are used only in synthetic local fixtures, never added to
production trust. A signature on test-plan metadata cannot substitute for
Authenticode or a real model/provider/production receiver receipt.

Next version integration is separate from the current Windows release.
