; Each UNSAT query rules out a violation of the stated model. SAT queries are negative controls.
(set-logic QF_LIA)
; P1. mobile/probe.mjs. m counts consecutive failures. h is the last two results (1 = failure).
(declare-const m Int)
(declare-const h Int)
(declare-const miss Bool)
(define-fun inv ((n Int)(s Int)) Bool
  (and (>= n 0) (<= 0 s) (< s 4)
    (= (= (mod s 2) 1) (>= n 1)) (= (= s 3) (>= n 2))))
(define-fun nextM () Int (ite miss (+ m 1) 0))
(define-fun nextH () Int (+ (mod (* 2 h) 4) (ite miss 1 0)))
(push)
(assert (not (inv 0 0)))
(check-sat) ; expect unsat
(pop)
(push)
(assert (inv m h))
(assert (or (not (inv nextM nextH)) (xor (>= nextM 3) (and miss (= h 3)))))
(check-sat) ; expect unsat
(pop)
; P2. mobile/queue.mjs. One SQLite snapshot. Rank 1..N is among relevant events, not all events.
; The SQL ordered limit reads exactly the first min(N,200) ranks. For a full batch the
; cursor boundary is rank 200. Otherwise the cursor is the snapshot high water, rank N.
(declare-const n Int)
(declare-const rank Int)
(define-fun readCount () Int (ite (< n 200) n 200))
(define-fun covered ((boundary Int)) Bool (and (<= 1 rank) (<= rank boundary)))
(push)
(assert (and (>= n 0) (<= 1 rank) (<= rank n)))
(assert (and (covered (ite (= readCount 200) 200 n)) (> rank readCount)))
(check-sat) ; expect unsat
(pop)
(push)
(assert (and (= n 201) (covered n) (> rank readCount)))
(check-sat) ; expect sat
(get-value (n rank))
(pop)
; P3. quota.mjs. A reservation uses both budgets and the next one observes it.
(declare-const day Int)
(declare-const task Int)
(declare-const dLimit Int)
(declare-const tLimit Int)
(declare-const u Int)
(declare-const v Int)
(define-fun allowed ((d Int)(t Int)(x Int)) Bool
  (and (<= x (- dLimit d)) (<= x (- tLimit t))))
(define-fun over () Bool (or (> (+ day u v) dLimit) (> (+ task u v) tLimit)))
(push)
(assert (and (>= day 0) (>= task 0) (> u 0) (> v 0) (allowed day task u) over))
(push)
(assert (allowed (+ day u) (+ task u) v))
(check-sat) ; expect unsat
(pop)
; Negative control: racing against an unreserved snapshot can exceed the day budget.
(assert (and (= day 0) (= task 0) (= dLimit 10) (= tLimit 20) (= u 6) (allowed day task v)))
(check-sat) ; expect sat
(get-value (day u v dLimit))
(pop)
; P4. Append one nonnegative reservation to a prefix whose day sum already equals
; the reference sum over [midnight, next midnight). Each stamp uses UTC seconds.
(declare-const today Int)
(declare-const other Int)
(declare-const atSecond Int)
(define-fun nextDaySum () Int (+ day (ite (= (div atSecond 86400) today) u 0)))
(define-fun inDay () Bool (and (<= (* today 86400) atSecond) (< atSecond (* (+ today 1) 86400))))
(push)
(assert (and (>= day 0) (> u 0) (not (= nextDaySum (+ day (ite inDay u 0))))))
(check-sat) ; expect unsat
(pop)
(push)
(assert (and (= today 1) (= other (div atSecond 86400)) (> other today)
             (> u 0) (not (= nextDaySum (+ day (ite (>= other today) u 0))))))
(check-sat) ; expect sat
(get-value (today other))
(pop)
; P5. If every dependency edge strictly reduces a topological rank, extending any
; nonempty decreasing path preserves its strict decrease. Hence no cycle can close.
(declare-const fromRank Int)
(declare-const viaRank Int)
(declare-const toRank Int)
(push)
(assert (and (> fromRank viaRank) (> viaRank toRank) (<= fromRank toRank)))
(check-sat) ; expect unsat
(pop)
; P6. The fixed simulation waits at least 180ms before a valid report.
(declare-const idx Int)
(declare-const oldP95 Int)
(push)
(assert (and (>= idx 0) (> oldP95 0) (<= oldP95 4500)))
(assert (<= (* 100 (+ 180 (mod (* idx 31) 140))) oldP95))
(check-sat) ; expect unsat
(pop)
; P7. One remote commit, lost acknowledgement, retry. Without receiver deduplication,
; local success-only cursors alone cannot guarantee exactly one remote side effect.
(declare-const delivered Bool)
(declare-const ack Bool)
(declare-const retryDelivered Bool)
(push)
(assert (and (=> ack delivered) (=> retryDelivered (not ack))
             (> (+ (ite delivered 1 0) (ite retryDelivered 1 0)) 1)))
(check-sat) ; expect sat
(get-value (delivered ack retryDelivered))
(pop)

; P65. Matched chat id and final error entry after the running/receipt guards.
; The provider quotes the rejected string, so it can contain a quota phrase.
; The last two guards express the alternative paths through the same function.
(declare-const p65BoundChat Bool)
(declare-const p65Idle Bool)
(declare-const p65FullError Bool)
(declare-const p65ContentPrefix Bool)
(declare-const p65QuotedQuota Bool)
(declare-const p65Succeeded Bool)
(declare-const p65Report Bool)
(define-fun p65Eligible () Bool
  (and p65BoundChat p65Idle p65FullError (not p65Succeeded) (not p65Report)))
(define-fun p65Rejection () Bool (and p65Eligible p65ContentPrefix))
(define-fun p65OldQuota () Bool (and p65Eligible p65QuotedQuota))
(define-fun p65Reassign () Bool (and (not p65Rejection) p65OldQuota))
(push)
(assert (and p65Rejection p65OldQuota))
(check-sat) ; expect sat
(get-value (p65ContentPrefix p65QuotedQuota p65OldQuota p65Reassign))
(pop)
(push)
; Exactly one route wins for an eligible final error matching one or both kinds.
(assert (distinct (xor p65Rejection p65Reassign)
  (and p65Eligible (or p65ContentPrefix p65QuotedQuota))))
(check-sat) ; expect unsat
(pop)

; P66. BEGIN IMMEDIATE serializes claims. Both processes live throughout this interval.
(push)
(declare-const occupied Bool)
(declare-const priorLive Bool)
(define-fun win1 () Bool (not (and occupied priorLive)))
(define-fun liveAfter1 () Bool (or win1 (and occupied priorLive)))
(define-fun win2 () Bool (not liveAfter1))
(assert (and win1 win2))
(check-sat) ; expect unsat
(pop)
; Counterexample to taking a live supervisor on heartbeat age alone.
(push)
(declare-const late Bool)
(declare-const alive Bool)
(assert (and late alive))
(check-sat) ; expect sat
(get-value (late alive))
(pop)

; P67. Exact task cutoff, scope, and evidence. Revocation before applying a new ref.
(push)
(declare-const created Int)
(declare-const cutoff Int)
(declare-const localGrant Bool)
(declare-const approved Bool)
(declare-const verified Bool)
(define-fun applyRef () Bool (and approved verified localGrant (> created cutoff)))
(assert (and applyRef (or (<= created cutoff) (not localGrant) (not verified))))
(check-sat) ; expect unsat
(pop)

; P68. A one-shot key is shared by all observers of a blocker in a single version.
(push)
(declare-const blockers Int)
(declare-const alreadyProbe Bool)
(define-fun useFirst () Bool (and (> blockers 0) (not alreadyProbe)))
(define-fun usedAfter () Bool (or alreadyProbe useFirst))
(define-fun useSecond () Bool (and (> blockers 1) (not usedAfter)))
(assert (and useFirst useSecond))
(check-sat) ; expect unsat
(pop)

; P69. Alias profiles can name the same underlying family.
(push)
(declare-const author Int)
(declare-const verifier Int)
(declare-fun family (Int) Int)
(assert (distinct author verifier))
(assert (= (family author) (family verifier)))
(check-sat) ; expect sat
(get-value (author verifier (family author) (family verifier)))
(assert (distinct (family author) (family verifier)))
(check-sat) ; expect unsat
(pop)

; P70. Last-writer clearing must not resurrect an older preference.
(push)
(declare-const storedAt Int)
(declare-const erasedAt Int)
(define-fun latest () Int (ite (> storedAt erasedAt) storedAt erasedAt))
(assert (< storedAt erasedAt))
(assert (= latest storedAt))
(check-sat) ; expect unsat
(pop)

; P71. A finished child alone cannot certify a group during a pending handoff.
(push)
(declare-const filesOK Bool)
(declare-const pendingHandoff Bool)
(declare-const peerOK Bool)
(assert (and filesOK pendingHandoff peerOK))
(check-sat) ; expect sat
(get-value (filesOK pendingHandoff peerOK))
(assert (and filesOK peerOK (not pendingHandoff)))
(check-sat) ; expect unsat
(pop)

; P72. Closed form of two-consecutive-fail rollback with idempotent receipt processing.
(push)
(declare-const originalKey Int)
(declare-const otherKey Int)
(declare-const previousFail Bool)
(declare-const nextFail Bool)
(define-fun streakAfter () Int
  (ite (= otherKey originalKey) (ite previousFail 1 0)
       (ite nextFail (+ 1 (ite previousFail 1 0)) 0)))
(assert (>= streakAfter 2))
(assert (or (= originalKey otherKey) (not previousFail) (not nextFail)))
(check-sat) ; expect unsat
(pop)
; P73. A field projected out of a receipt key permits cross-version collisions.
(push)
(declare-const v1 Int)
(declare-const v2 Int)
(declare-const a1 Int)
(declare-const a2 Int)
(assert (and (> v1 0) (> v2 0) (distinct v1 v2) (= a1 a2) (> a1 0)))
(check-sat) ; expect sat
(get-value (v1 v2 a1 a2))
(assert (and (= v1 v2) (= a1 a2)))
(check-sat) ; expect unsat
(pop)
