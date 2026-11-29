; Theorem 3 -- Sendability & Multi-Core Worker Isolation
; (spec/proof-obligations.md).
;
; Part A (data-race freedom) has three layers:
;   A1  the Sendability checker: an accepted task captures no mutable binding
;       and no non-sendable service, so workers share no mutable JS heap cell;
;   A2  the work cursor: Atomics.add on SABWordNextTask hands every task index
;       to exactly one worker;
;   A3  the SharedArrayBuffer: task idx writes only the byte slice
;       [outputOffset + idx*outputStride, outputOffset + (idx+1)*outputStride),
;       which is disjoint from every other slice and from the 64-byte header.
; Part B (structured cancellation) models the control header as shared memory
; and proves SABWordCancelFlag is monotone 0 -> 1 inside one generation and
; that every polling worker observes it.
;
; Every (check-sat) is announced by an (echo "@check <kind> <id> <expect>")
; line. verify.go matches Z3's stdout against these announcements strictly.
(set-option :smt.mbqi true)

; ---- frozen ABI constants (contracts.go / runtime-abi.d.ts) ----------------
(define-const SAB_GEN Int 0)
(define-const SAB_NEXT Int 1)
(define-const SAB_CANCEL Int 3)
(define-const SAB_HEADER_BYTES Int 64)

; ---- A1: capture graph and checker -----------------------------------------
(declare-sort Binding 0)
(declare-sort Task 0)
(declare-fun Mutable (Binding) Bool)
(declare-fun Service (Binding) Bool)
(declare-fun SendableService (Binding) Bool)
(declare-fun Captures (Task Binding) Bool)
(declare-fun Foreign (Task) Bool)
; SendabilityKind: 1 pure, 2 value, 3 mutable-capture, 4 service, 5 foreign.
(declare-fun classify (Task) Int)

(assert (forall ((t Task)) (and (<= 1 (classify t)) (<= (classify t) 5))))
; BEGIN checker-mutable
(assert (forall ((t Task) (b Binding))
  (=> (and (Captures t b) (Mutable b)) (= (classify t) 3))))
; END checker-mutable
(assert (forall ((t Task) (b Binding))
  (=> (and (Captures t b) (Service b) (not (SendableService b)))
      (or (= (classify t) 3) (= (classify t) 4)))))
(assert (forall ((t Task))
  (=> (Foreign t) (>= (classify t) 3))))

; IsSendable(kind) == SendablePure || SendableValue.
(define-fun accepted ((t Task)) Bool
  (or (= (classify t) 1) (= (classify t) 2)))

; ---- A3: memory accesses ----------------------------------------------------
(declare-const off Int)
(declare-const stride Int)
(declare-const total Int)

; BEGIN slice
(define-fun slice-addr ((idx Int) (byte Int)) Int
  (+ off (* idx stride) byte))
; END slice

; A worker running task idx touches memory in exactly two ways: an atomic
; access to a header word, or a plain write inside its own output slice.
(define-fun worker-access ((idx Int) (byte Int) (addr Int) (write Bool) (atomic Bool)) Bool
  (or (and atomic (<= 0 addr) (< addr SAB_HEADER_BYTES))
      (and write (not atomic)
           (<= 0 byte) (< byte stride)
           (= addr (slice-addr idx byte)))))

(define-fun race ((th1 Int) (a1 Int) (w1 Bool) (at1 Bool)
                  (th2 Int) (a2 Int) (w2 Bool) (at2 Bool)) Bool
  (and (not (= th1 th2)) (= a1 a2) (or w1 w2) (not (and at1 at2))))

(define-fun layout-ok () Bool
  (and (>= off SAB_HEADER_BYTES) (> stride 0) (> total 0)))

; ---- B: control header as shared memory -------------------------------------
(define-sort Mem () (Array Int Int))
(define-fun gen ((m Mem)) Int (select m SAB_GEN))
(define-fun cancel ((m Mem)) Int (select m SAB_CANCEL))

; Any step a worker or the parent takes inside one batch generation. Workers
; and the parent may only ever store 1 into the cancel word; every other
; header word (cursor, completion counter, error flag) is unconstrained.
; BEGIN step
(define-fun step-in-gen ((m Mem) (n Mem)) Bool
  (and (= (gen n) (gen m))
       (or (= (cancel n) (cancel m)) (= (cancel n) 1))))
; END step

; The parent publishes a new batch: generation bump plus flag reset.
(define-fun new-batch ((m Mem) (n Mem)) Bool
  (and (= (gen n) (+ (gen m) 1)) (= (cancel n) 0)))

; A worker poll is Atomics.load on the one shared word. It is the same word
; for every worker, so the worker id cannot influence the value read.
(define-fun poll ((worker Int) (m Mem)) Int (select m SAB_CANCEL))
(define-fun runs-task ((worker Int) (m Mem)) Bool (= (poll worker m) 0))

(declare-const ta Task)
(declare-const tb Task)
(declare-const bx Binding)
(declare-const i Int)
(declare-const j Int)
(declare-const bi Int)
(declare-const bj Int)
(declare-const addr1 Int)
(declare-const addr2 Int)
(declare-const w1 Bool)
(declare-const w2 Bool)
(declare-const at1 Bool)
(declare-const at2 Bool)
(declare-const th1 Int)
(declare-const th2 Int)
(declare-const cursor Int)
(declare-const others Int)
(declare-const m0 Mem)
(declare-const m1 Mem)
(declare-const m2 Mem)
(declare-const wk1 Int)
(declare-const wk2 Int)

; ---------------------------------------------------------------------------
; Sanity: the model is satisfiable and not degenerate. An accepted task and a
; rejected task both exist, two tasks own distinct slices, and a batch moves
; its cancel flag 0 -> 1 with a worker observing it.
; ---------------------------------------------------------------------------
(push)
(echo "@check sanity model-sat-accepting-and-rejecting-and-cancelling sat")
(assert (accepted ta))
(assert (Captures ta bx))
(assert (not (accepted tb)))
(assert (and (= off 64) (= stride 8) (= total 2)))
(assert (worker-access 0 3 addr1 true false))
(assert (worker-access 1 3 addr2 true false))
(assert (not (= addr1 addr2)))
(assert (= (cancel m0) 0))
(assert (step-in-gen m0 m1))
(assert (= (cancel m1) 1))
(assert (not (runs-task 7 m1)))
(assert (runs-task 7 m0))
(check-sat)
(pop)

; ---------------------------------------------------------------------------
; 3A.1  Checker soundness: an accepted task captures no mutable binding and
; no non-sendable service.
; ---------------------------------------------------------------------------
(push)
(assert (accepted ta))
(assert (Captures ta bx))
(echo "@check premise 3A.1-accepted-task-captures-are-sendable sat")
(check-sat)
(assert (not (and (not (Mutable bx))
                  (or (not (Service bx)) (SendableService bx))
                  (not (Foreign ta)))))
(echo "@check obligation 3A.1-accepted-task-captures-are-sendable unsat")
(check-sat)
(pop)

; ---------------------------------------------------------------------------
; 3A.2  No shared mutable heap cell: two distinct accepted tasks may share a
; captured binding, but never a mutable one.
; ---------------------------------------------------------------------------
(push)
(assert (not (= ta tb)))
(assert (accepted ta))
(assert (accepted tb))
(assert (Captures ta bx))
(assert (Captures tb bx))
(echo "@check premise 3A.2-no-shared-mutable-heap-reference sat")
(check-sat)
(assert (Mutable bx))
(echo "@check obligation 3A.2-no-shared-mutable-heap-reference unsat")
(check-sat)
(pop)

; ---------------------------------------------------------------------------
; 3A.3  Unique claims: the atomic cursor hands out distinct task indices.
; Worker 1 reads `cursor` and bumps it; any number `others` of further claims
; happen; worker 2 then reads its index.
; ---------------------------------------------------------------------------
(push)
(assert (>= cursor 0))
(assert (>= others 0))
(assert (= i cursor))
(assert (= j (+ (+ cursor 1) others)))
(echo "@check premise 3A.3-atomic-cursor-claims-are-unique sat")
(check-sat)
(assert (not (and (not (= i j)) (< i j))))
(echo "@check obligation 3A.3-atomic-cursor-claims-are-unique unsat")
(check-sat)
(pop)

; ---------------------------------------------------------------------------
; 3A.4  Disjoint slices: distinct task indices never address the same byte.
; ---------------------------------------------------------------------------
(push)
(assert layout-ok)
(assert (and (<= 0 i) (< i j) (< j total)))
(assert (and (<= 0 bi) (< bi stride) (<= 0 bj) (< bj stride)))
(echo "@check premise 3A.4-output-slices-are-disjoint sat")
(check-sat)
(assert (= (slice-addr i bi) (slice-addr j bj)))
(echo "@check obligation 3A.4-output-slices-are-disjoint unsat")
(check-sat)
(pop)

; ---------------------------------------------------------------------------
; 3A.5  Slices stay inside the output region and off the control header.
; ---------------------------------------------------------------------------
(push)
(assert layout-ok)
(assert (and (<= 0 i) (< i total)))
(assert (and (<= 0 bi) (< bi stride)))
(echo "@check premise 3A.5-output-slices-miss-header-and-stay-in-bounds sat")
(check-sat)
(assert (not (and (>= (slice-addr i bi) SAB_HEADER_BYTES)
                  (< (slice-addr i bi) (+ off (* total stride))))))
(echo "@check obligation 3A.5-output-slices-miss-header-and-stay-in-bounds unsat")
(check-sat)
(pop)

; ---------------------------------------------------------------------------
; 3A.6  Data-race freedom on the SharedArrayBuffer: no two accesses by two
; workers running distinct task indices form a race.
; ---------------------------------------------------------------------------
(push)
(assert layout-ok)
(assert (and (<= 0 i) (< i j) (< j total)))
(assert (worker-access i bi addr1 w1 at1))
(assert (worker-access j bj addr2 w2 at2))
(assert (not (= th1 th2)))
(echo "@check premise 3A.6-no-data-race-between-workers sat")
(check-sat)
(assert (race th1 addr1 w1 at1 th2 addr2 w2 at2))
(echo "@check obligation 3A.6-no-data-race-between-workers unsat")
(check-sat)
(pop)

; ---------------------------------------------------------------------------
; 3B.1  Monotonicity: inside one generation the flag never decreases and the
; only change it can make is 0 -> 1.
; ---------------------------------------------------------------------------
(push)
(assert (or (= (cancel m0) 0) (= (cancel m0) 1)))
(assert (step-in-gen m0 m1))
(echo "@check premise 3B.1-cancel-flag-is-monotone-in-generation sat")
(check-sat)
(assert (not (and (>= (cancel m1) (cancel m0))
                  (or (= (cancel m1) 0) (= (cancel m1) 1))
                  (=> (not (= (cancel m1) (cancel m0)))
                      (and (= (cancel m0) 0) (= (cancel m1) 1))))))
(echo "@check obligation 3B.1-cancel-flag-is-monotone-in-generation unsat")
(check-sat)
(pop)

; ---------------------------------------------------------------------------
; 3B.2  Stability (inductive step): once set, the flag is still set after any
; further step of the same generation. By induction it stays set for the
; rest of the batch.
; ---------------------------------------------------------------------------
(push)
(assert (= (cancel m0) 1))
(assert (step-in-gen m0 m1))
(assert (step-in-gen m1 m2))
(echo "@check premise 3B.2-cancel-flag-stays-set sat")
(check-sat)
(assert (not (and (= (cancel m1) 1) (= (cancel m2) 1) (= (gen m2) (gen m0)))))
(echo "@check obligation 3B.2-cancel-flag-stays-set unsat")
(check-sat)
(pop)

; ---------------------------------------------------------------------------
; 3B.3  Visibility: after the flag is set, every worker that polls later in
; the same generation observes 1 and skips its remaining work.
; ---------------------------------------------------------------------------
(push)
(assert (= (cancel m0) 1))
(assert (step-in-gen m0 m1))
(assert (not (= wk1 wk2)))
(echo "@check premise 3B.3-every-polling-worker-observes-cancel sat")
(check-sat)
(assert (not (and (= (poll wk1 m1) 1)
                  (= (poll wk2 m1) 1)
                  (not (runs-task wk1 m1))
                  (not (runs-task wk2 m1)))))
(echo "@check obligation 3B.3-every-polling-worker-observes-cancel unsat")
(check-sat)
(pop)

; ---------------------------------------------------------------------------
; 3B.4  A reset needs a new generation: over the full transition relation
; (in-generation step or new batch) a 1 -> 0 change implies a larger
; generation number.
; ---------------------------------------------------------------------------
(push)
(assert (= (cancel m0) 1))
(assert (or (step-in-gen m0 m1) (new-batch m0 m1)))
(assert (= (cancel m1) 0))
(echo "@check premise 3B.4-flag-reset-only-with-new-generation sat")
(check-sat)
(assert (not (= (gen m1) (+ (gen m0) 1))))
(echo "@check obligation 3B.4-flag-reset-only-with-new-generation unsat")
(check-sat)
(pop)
