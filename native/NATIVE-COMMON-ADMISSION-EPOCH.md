# Strict native mail common admission epoch (isolated b42 successor)

The native original-mail effect is the existing OrchestrationDb message insertion and independently
attested terminal take/ack transaction. The new strict path is reachable only from the actual
NativeOwnerMainEnrollment private object:

- `mailCommonEpoch: true` and `mailCommonEpochCaller: <independently qualified dedicated mail caller fingerprint>`
  require an existing independently verified NativeTerminalMailSource as well as the original native owner-main
  enrollment. A run/ordinary shared local caller is not a dedicated mail role.
- `prepareTerminalMailCommonEpochOriginal(key)` derives the complete actual NativeTerminalMailGrant
  from the verified source, checks current pinned terminal identities, then writes the immutable original,
  exact grant digest, grant SHA and epoch, receiver incarnation and retirement state together in the same
  protected native DB transaction. The dedicated caller is persistently recorded before any strict send.
- `retireTerminalMailCommonEpochOriginal(key,role)` is a one-way original-key retirement on that same
  database. Both owner and transport withdrawal must commit here before being acknowledged as retired.
  Retirement can precede original prepare, and reentrant withdrawal inside prepare/send/take/ack sets
  sticky pending, rolls the effect transaction back, and returns false (unconfirmed retirement).
  The authority must retry *retirement*, not the original action, after that transaction exits.
- The existing real native send insertion and take/ack final verification examine the common epoch
  from the very same receiver database after the last external callback. A dedicated strict caller
  without its original registration cannot fall back into the old ordinary message path. A legacy
  mail host cannot consume a strict original or re-enroll a known dedicated caller.
- Strict connection uses SQLite synchronous FULL for its receiver transactions. All SQL mode markers,
  original identifiers, epoch and retirement facts are immutable through normal SQL operations;
  DELETE/REPLACE/retirement-revive are rejected. Any unconfirmed crash/ack, missing source, retired
  epoch, replaced original incarnation or unknown status denies additional effect. Native status is
  still a diagnostic `state:unknown`, even after accepted/taken/explicitAck observations. It does not
  supply a formal V2 applied receipt or non-entry retry grant.

The actual Live local cooperating Worker patch (9589999) applies the corresponding fence to its own
local-only receiver DB. **These are distinct receivers.** A formal Live client must consume the native
private authenticated receiver/registrar interface and native authoritative original status; it must
not copy native state into a separate LocalMailbox or give Live arbitrary read access to the native
database. Do not introduce a common Boolean callback masquerading as a transaction. No production
owner-main enrollment/signer runtime is created here; the stock no-enrollment behavior stays disabled,
and the independent complete signed autonomous Live package/host and actual role registrar remain gates.

Tests are actual native runtime source, real SQLite, scoped test-only authority and ephemeral existing
type of signer fixture (never registered or persisted into product trust), real terminal identity data
fixtures, and an independent OS child process abruptly exiting after a real native DB commit.
They do not prove a real external Worker, physical/provider effects, screen, model calls, snapshots
or product signing. A malicious same-user process able to replace the entire protected DB/backup is
not addressed by SQLite triggers. This is a finite source repair, not release approval.

## Bounded unconfirmed retirement
The runtime has a maximum of 1024 distinct unconfirmed original retirements; a further unresolved key irrevocably stops admission for the original enrollment. Successful SQL retirement releases the local pending marker only after its immutable record commits; failure never erases an earlier denial. Safe original-key retirement may continue after admission is stopped, including at the persistent table capacity.
