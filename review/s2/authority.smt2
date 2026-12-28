; Atomic DB transitions. IDs are fresh, epoch 0 = absent. bool bound = ticket-launched.
(set-logic QF_LIA)
(declare-const w0 Int)
(declare-const w Int)
(declare-const c0 Int)
(declare-const c Int)
(declare-const bound Bool)
(declare-const identity Bool)
(declare-const launching Bool)
(declare-const run Bool)
(assert (and (> w0 0) (> c0 0) (>= w 0) (>= c 0)))
(define-fun parentOK () Bool (or (not bound) (= w w0)))
(define-fun grant () Bool (and (= c c0) parentOK))
(define-fun eligible () Bool (and identity launching (not run)))
(define-fun admission () Bool (and grant eligible))
; F1 cached before transfer. W changes while C row remains live.
(push)
(assert (and bound (distinct w w0) (= c c0) eligible))
(check-sat) ; expect sat
(get-value (w0 w c0 c eligible admission))
(pop)
; F2 old authority does not admit a new send after either relevant transfer.
(push)
(assert (and admission (or (distinct c c0) (and bound (distinct w w0)))))
(check-sat) ; expect unsat
(pop)
; F3 manual controller is not bound to a supervisor.
(push)
(assert (and admission (not bound) (distinct w w0)))
(check-sat) ; expect sat
(get-value (bound w0 w c0 c admission))
(pop)
; F4 torn identity / cancellation / attached run.
(push)
(assert (and admission (or (not identity) (not launching) run)))
(check-sat) ; expect unsat
(pop)
; F5 a remote commit may outlive a valid synchronous admission.
(declare-const afterC Int)
(declare-const packetDelivered Bool)
(define-fun writeLater () Bool (and admission packetDelivered))
(push)
(assert (and writeLater (> afterC c)))
(check-sat) ; expect sat
(get-value (c afterC admission writeLater))
(pop)
; F6 if receiver checks generation atomically with the write, that trace is ruled out.
(push)
(assert (and writeLater (> afterC c) (= afterC c)))
(check-sat) ; expect unsat
(pop)
; F7 same persisted unknown status whether initial write happened or not.
; Blind retry or permanent hold cannot yield exactly one effect in both worlds.
(declare-const resend Bool)
(define-fun writesA () Int (ite resend 1 0))
(define-fun writesB () Int (+ 1 writesA))
(push)
(assert (and (= writesA 1) (= writesB 1)))
(check-sat) ; expect unsat
(pop)
(push)
(assert (and resend (= writesB 2)))
(check-sat) ; expect sat
(get-value (resend writesA writesB))
(pop)
(push)
(assert (and (not resend) (= writesA 0)))
(check-sat) ; expect sat
(get-value (resend writesA writesB))
(pop)
; F10-F12 one original logical key, no signed replay capability, no task revision.
; p=0 init, p=1 durably reserved before send, p=2 ambiguous, p=3 observed.
; step 0 reserve,1 issue,2 crash,3 reconcile with evidence,4 read-only or wait.
(declare-const p Int)
(declare-const n Int)
(declare-const step Int)
(define-fun inv ((state Int) (sent Int)) Bool
 (and (<= 0 state) (<= state 3) (<= 0 sent) (<= sent 1) (=> (<= state 1) (= sent 0))))
(define-fun send () Bool (and (= p 1) (= step 1) admission))
(define-fun nextP () Int
 (ite (and (= p 0) (= step 0)) 1
 (ite (or send (and (= step 2) (= p 1))) 2
 (ite (and (= step 3) (= p 2)) 3 p))))
(define-fun nextN () Int (+ n (ite send 1 0)))
(push)
(assert (not (inv 0 0)))
(check-sat) ; expect unsat
(pop)
(push)
(assert (inv p n))
(assert (not (inv nextP nextN)))
(check-sat) ; expect unsat
(pop)
; F12 if recovery resets ambiguous to reserved, two sends possible for the same key.
(push)
(assert (and (= p 2) (= n 1) admission))
(define-fun unsafeP () Int (ite (= p 2) 1 p))
(assert (> (+ n (ite (= unsafeP 1) 1 0)) 1))
(check-sat) ; expect sat
(get-value (p n unsafeP admission))
(pop)
; F13 receiver deduplication induction. For this frozen key, committed set membership
; and the independent effect must change atomically and never expire.
(declare-const seen Bool)
(declare-const incoming Bool)
(define-fun accept () Bool (and incoming (not seen)))
(define-fun seenNext () Bool (or seen accept))
(define-fun countNext () Int (+ n (ite accept 1 0)))
(push)
(assert (= n (ite seen 1 0)))
(assert (or (> countNext 1) (distinct countNext (ite seenNext 1 0))))
(check-sat) ; expect unsat
(pop)
; F14 key expiry breaks the induction premise.
(push)
(assert (and (not seen) incoming (= n 1) (= countNext 2)))
(check-sat) ; expect sat
(get-value (seen incoming n countNext))
(pop)
