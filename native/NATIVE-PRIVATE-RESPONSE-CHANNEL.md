# Owner-main private response slot (isolated candidate; no formal enrollment)

Parent: 1f0f22b2e7cc5cf28c739cc46430cbb2d0ebe91e
Tree: 387b9c9ab081cec08a791f586c2c3e85a067a660

The existing NativeOwnerMainIngress.receive accepts a transport-supplied
AuthenticatedNativeResponseSink but the stock product has no implementation
of that sink and no independently enrolled host. This candidate implements
the connection-owned response slot on the already-existing owner-main path.
An independently enrolled registrar must explicitly supply the ORIGINAL
private transport capability with an authenticated, connection-specific
identity, current signed request authorization and one-shot actual local
transport enqueue. The stock bootstrap still supplies no enrollment.
No environment, configuration, public RPC, same-user SID, PID or test
credential can be used to enroll the formal host.

When the explicit private transport is supplied, receivePrivate is the only
response path for this enrollment; the historic caller-supplied sink is
refused. Existing signed native grant, local transport fingerprint checks,
private request claim, original effect receipt, DB scope and f13 mail
separate-caller/common-epoch authority stay unchanged. The old protocol does
not by itself establish the new independently registered formal run role.
That requires an approved identity/registry contract, not weakening the
currently required local fingerprint check.

Invariant: the actual receiver's original DB lease enqueues a bounded copy
into a private one-response slot while the SQLite lock is held. Only success
from the exact original dispatch permits one synchronous handoff on the
original transport, after DB COMMIT. Before the handoff the slot is consumed;
connection/owner/current signed request and expiry are rechecked and the
transport must itself fence exact request+identity at enqueue. False, throw,
async result or observed post-handoff loss is unknown and irreversibly
retires the channel. Nothing here promises delivery. Original durable claim
remains the replay fence on restart. New status requests require a current
independent authority and must not become replays.

Tests: deterministic finite combinations of original binding mismatch,
response hash/time, callback/source change, lost owner/transport lease and
unknown commit/handoff, actual local SQLite native owner and actual private
OS IPC child (test-only identity, explicit fixture). No model, screen,
production signer or genuine external enrollment is claimed. Real signed
Windows product, full autonomous release manifest, true original process
handle/verified image/session/role registry and private transport credential
are still mandatory production prerequisites.
## Local monotonic expiry follow-up

The original UTC notAfter from the native receiver grant remains mandatory.
After first observation of that exact expiry, preserve a same-process
monotonic deadline from the original remaining duration, before authority
callbacks or copying. Recheck both clocks before staging/handing off and
after the original callback; pass the monotonic deadline to the private
transport for its actual enqueue edge. This is strictly supplementary
and never an external grant or wire field. Unknown delayed callback does
not undo or reclassify the attempted handoff, and the channel stays retired.
Original b33 finite properties used real monotonic waiting with a held
or moved-back test UTC function (no system clock change): four red, forward
UTC expiry still green. Separate fixed proof is kept; no production
transport authority or independently enrolled host is claimed.

## Earliest receiver observation (local monotonic supplementary fence)

The same response lease now samples wall and monotonic clocks before its first external source/current-channel callback. Only after the original signed source, canonical grant row, caller and epoch match does it derive the minimum remaining interval. Later observed time can only shorten that exact deadline; observed expiry is sticky. The receiver carries the local monotonic bound to the private synchronous staged response before COMMIT; staging can only tighten it. The original transport must still check the bound at the actual enqueue point. The durable original request claim, unchanged signed UTC notAfter, distinct fresh status queries, and independent source/revocation checks remain authoritative. A response unknown never proves the original native effect did not occur. This supplement covers only the local admitted response request. It supplies no earlier cross-process authorization clock, signer, registrar, transport identity, or formal acceptance; the stock product remains unregistered.
