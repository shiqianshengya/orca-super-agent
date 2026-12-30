# Private scheduler coordinator exclusivity (isolated review)
Parent: f6381dc5fbbc5ca712e862396120d3f3df18c117. No new scheduler,
worker launcher, provider, transport registration, signing or production
bootstrap. Original tasks.sqlite controller/Watchdog ownership remains
unchanged. Native grants and effect receipts continue to belong to the
same original OrchestrationDb.

Before this change, two independently attested signed initial-supervision
grants for different principals/queue scopes could use one identical
retained native coordinator pane, process incarnation, workspace and original
operation identity. Each could commit a separate real native Run receipt.
The preserved regression uses local ephemeral Ed25519 and actual SQLite
owner admission only; no Worker or real provider is invoked.

The same existing native grant-writer transaction now refuses a competing
private principal while another unrevoked grant occupies the exact original
process slot. Expired but unrevoked is still not retirement. A moved-pane
alias in the same native runtime does not interrupt process identity.
The read source also refuses both competing legacy rows instead of choosing,
deleting or silently replacing an owner. Existing original receipt rows,
including ready initial-Run creation, are not retirement proof; a different
principal cannot use the old pane or the same original process evidenced
by the retained signed grant history. The existing native source and receipt
contracts continue to recheck authority within the actual effect boundary.
Foreign rows can only deny, never establish positive authority.

Ordinary user/manual Run creation and deliberate multiple Runs remain
unchanged. Legitimate successive tasks within one queue, ordinary epoch
updates, independently pinned different coordinators, and explicit signed
revocation before any original native effect continue to work. An old slot
with existing native receipt requires separately established formal downstream
retirement before reusing the same original coordinator under a new scope;
this candidate does not invent that evidence or auto-transfer by TTL.

Still required: real independent formal scheduler registrar, authorized
original tasks.sqlite owner/ticket and physical transport, complete native
Worker effects and authoritative signed receipts, actual joint acceptance.
