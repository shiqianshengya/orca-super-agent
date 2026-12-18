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
