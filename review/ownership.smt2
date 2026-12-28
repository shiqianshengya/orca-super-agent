; Integers represent non-reused ownership epochs, ticket nonces and process identities.
; Q1 counterexample: a cached observation can survive a release.
(set-logic QF_LIA)
(declare-const initial Int)
(declare-const cached Int)
(declare-const successor Int)
(declare-const changed Bool)
(define-fun atFork () Int (ite changed successor initial))
(assert (> initial 0))
(assert (> successor initial))
(assert (= cached initial))
(push)
(assert (distinct cached atFork))
(check-sat) ; expect sat
(get-value (initial cached changed atFork))
(pop)
; Q2 Acquire mutex and refresh owner under the same write lock that covers fork.
(declare-const fresh Bool)
(declare-const idle Bool)
(define-fun canFork () Bool (and fresh (= cached atFork) idle))
(push)
(assert (and canFork changed))
(check-sat) ; expect unsat
(pop)
; Q3/Q4 Transfer between committed fork and admission. Ticket alone is insufficient.
(declare-const moved Bool)
(declare-const committed Bool)
(define-fun atAdmission () Int (ite moved (+ atFork 1) atFork))
(define-fun sameTicket () Bool (and canFork committed))
(push)
(assert (and sameTicket (distinct atAdmission cached)))
(check-sat) ; expect sat
(get-value (cached atFork atAdmission))
(pop)
(define-fun admitted () Bool (and sameTicket (= atAdmission cached)))
(push)
(assert (and admitted (or moved changed (not committed))))
(check-sat) ; expect unsat
(pop)
; Q5 A delayed callback may clear only the exact object it captured.
(declare-const launched Int)
(declare-const current Int)
(define-fun retired () Int (ite (= launched current) 0 current))
(push)
(assert (and (distinct launched current) (distinct retired current)))
(check-sat) ; expect unsat
(pop)
; Q6/Q7 Base + inductive step for one immutable key in a serialized durable set.
; Includes retries, failed transactions and read-only intervals.
(define-fun valid ((seen Bool)(count Int)) Bool (= count (ite seen 1 0)))
(push)
(assert (not (valid false 0)))
(check-sat) ; expect unsat
(pop)
(declare-const seen Bool)
(declare-const writes Int)
(declare-const request Bool)
(define-fun accept () Bool (and request committed (not seen)))
(define-fun seen2 () Bool (or seen accept))
(define-fun writes2 () Int (+ writes (ite accept 1 0)))
(push)
(assert (and (valid seen writes) (or (not (valid seen2 writes2)) (> writes2 1))))
(check-sat) ; expect unsat
(pop)
; Q8 Counterexample if two processes observe the same absence without serialization.
(push)
(assert (and request committed (not seen) (valid seen writes)))
(assert (> (+ writes (ite accept 1 0) (ite accept 1 0)) 1))
(check-sat) ; expect sat
(get-value (request committed seen writes))
(pop)
; Q9+10 Two concurrent claimants in either write order, empty or live retained owner.
(declare-const occupied Bool)
(declare-const aFirst Bool)
(define-fun aWins () Bool (and aFirst (not occupied)))
(define-fun afterA () Bool (or occupied aWins))
(define-fun bWins () Bool (not afterA))
(define-fun afterB () Bool (or afterA bWins))
(define-fun aSecondWins () Bool (and (not aFirst) (not afterB)))
(push)
(assert (and (or aWins aSecondWins) bWins))
(check-sat) ; expect unsat
(pop)
(push)
(assert (and (not occupied) (not (or aWins bWins aSecondWins))))
(check-sat) ; expect unsat
(pop)
