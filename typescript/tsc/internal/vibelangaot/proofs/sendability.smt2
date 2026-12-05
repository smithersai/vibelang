; Theorem 3 -- Sendability & Multi-Core Worker Isolation
; (spec/proof-obligations.md).
;
; Part A (data-race freedom), three layers:
;   A1  the Sendability checker. sendability.go scans every reference of a
;       kernel body and rejects at the first non-sendable one. The scan LOOP
;       is modelled and proved by induction (3A.1-3A.3); the verdict per
;       reference kind is a defined function, not an axiom.
;   A2  the work cursor. Atomics.add on SABWordNextTask is a finite Int32
;       fetch-and-add; inside one batch it never wraps and hands every task
;       index to at most one worker (3A.4).
;   A3  the SharedArrayBuffer. Task idx writes only its own output slot and
;       its own string arena; both are disjoint from every other task's and
;       from the 64-byte header (3A.5-3A.7).
; Part B (structured cancellation) is a transition system of the real batch
; protocol (bunemit/rtlib/pool.go, packages/aot-runtime/src/pool.ts and
; pool-worker.ts), one atomic operation per step:
;   owner   O0 idle
;           O0 -> O1   GEN := nextGen(GEN)            (odd: quiesce)
;           O1 -> O2   observes READY == threads      (every worker parked)
;           O2 -> O3   CANCEL := 0, TOTAL, DONE := 0, NEXT := 0
;           O3 -> O4   GEN := nextGen(GEN); notify    (even: publish)
;           O4 -> O0   observes DONE >= TOTAL
;   worker  W0 -> W1   READY += 1                     (parked)
;           W1 -> W2   READY -= 1                     (unparked, BEFORE the re-read)
;           W2 -> W3   re-reads GEN: even -> claim loop, odd/-1 -> W0
;           W3 -> W4   idx := fetch-add(NEXT); idx out of range -> W0
;           W4 -> W5   polls CANCEL == 0 (W4 -> W6 when it reads 1)
;           W5 -> W6   runs the task (a failure stores CANCEL := 1)
;           W6 -> W3   DONE += 1
; The generation bump and the CANCEL reset are SEPARATE steps, GEN first.
; One worker w is explicit. Every other worker is the environment: `ro` of
; them are parked (0 <= ro <= threads - 1), and by symmetry they obey the
; guarantee proved for w (they touch NEXT/CANCEL/DONE only outside O2/O3).
;
; Every (check-sat) is announced by an (echo "@check <kind> <id> <expect>")
; line. verify.go matches Z3's stdout against these announcements strictly.

(define-const SAB_GEN Int 0)
(define-const SAB_NEXT Int 1)
(define-const SAB_CANCEL Int 3)
(define-const SAB_HEADER_BYTES Int 64)
(define-const INT32_MAX Int 2147483647)
(define-const MAX_THREADS Int 65536)

; ---- A1: the Sendability checker ------------------------------------------
; Reference kinds, one per branch of sendCheck.reference/body.
(define-const R_LOCAL Int 0)
(define-const R_SENDABLE_FN Int 1)
(define-const R_MUTABLE_OUTER Int 2)
(define-const R_MUTABLE_MODULE Int 3)
(define-const R_MODULE_CONST Int 4)
(define-const R_PROPERTY_WRITE Int 5)
(define-const R_HOST_GLOBAL Int 6)
(define-const R_SERVICE Int 7)
(define-const R_RUNTIME_OBJECT Int 8)
(define-const R_UNANALYZED Int 9)

; What a reference kind IS, independently of the checker.
(define-fun is-mutable ((r Int)) Bool
  (or (= r R_MUTABLE_OUTER) (= r R_MUTABLE_MODULE) (= r R_MODULE_CONST) (= r R_PROPERTY_WRITE)))
(define-fun is-service ((r Int)) Bool (or (= r R_HOST_GLOBAL) (= r R_SERVICE)))
(define-fun is-foreign ((r Int)) Bool (or (= r R_RUNTIME_OBJECT) (= r R_UNANALYZED)))

; The checker's verdict for one reference: 0 accepts it, otherwise the
; SendabilityKind it rejects with (3 mutable capture, 4 service, 5 foreign).
; BEGIN verdict
(define-fun verdict ((r Int)) Int
  (ite (or (= r R_LOCAL) (= r R_SENDABLE_FN)) 0
  (ite (or (= r R_MUTABLE_OUTER) (= r R_MUTABLE_MODULE) (= r R_MODULE_CONST) (= r R_PROPERTY_WRITE)) 3
  (ite (or (= r R_HOST_GLOBAL) (= r R_SERVICE)) 4 5))))
; END verdict

; One iteration of the scan over refs: the first rejection is final.
; BEGIN scan
(define-fun scan-step ((res Int) (r Int)) Int (ite (not (= res 0)) res (verdict r)))
; END scan

(declare-const refs (Seq Int))
(declare-const si Int)
(declare-const sres Int)
(declare-const sj Int)
; Loop invariant at Skolem position sj: while no rejection was recorded,
; every reference scanned so far was accepted.
(define-fun scan-inv ((i Int) (res Int)) Bool
  (and (<= 0 i) (<= i (seq.len refs))
       (=> (and (= res 0) (<= 0 sj) (< sj i)) (= (verdict (seq.nth refs sj)) 0))))

; ---- A2: the Int32 cursor -------------------------------------------------
(define-fun wrap32 ((x Int)) Int (- (mod (+ x 2147483648) 4294967296) 2147483648))
; Atomics.add(ctrl, SAB_NEXT, 1) returns the OLD value.
; BEGIN claim
(define-fun claim-index ((cursor Int)) Int cursor)
(define-fun claim-next ((cursor Int)) Int (wrap32 (+ cursor 1)))
; END claim

; ---- A3: the buffer layout (pool-layout.ts) -------------------------------
(declare-const tasks Int)
(declare-const payload Int)
(declare-const result Int)
(declare-const arena Int)
(declare-const task-arena Int)
(define-fun input-base () Int SAB_HEADER_BYTES)
(define-fun output-base () Int (+ input-base (* tasks payload)))
(define-fun arena-base () Int (+ output-base (* tasks result)))
(define-fun task-arena-base () Int (+ arena-base arena))
(define-fun total-bytes () Int (+ task-arena-base (* tasks task-arena)))
(define-fun layout-ok () Bool
  (and (>= tasks 1) (>= payload 0) (>= result 0) (>= arena 0) (>= task-arena 0)
       (<= total-bytes INT32_MAX)))

; BEGIN slice
(define-fun slot-addr ((idx Int) (byte Int)) Int (+ output-base (* idx result) byte))
(define-fun arena-addr ((idx Int) (byte Int)) Int (+ task-arena-base (* idx task-arena) byte))
; END slice

; A worker running task idx touches memory in exactly three ways: an atomic
; access to a header word, a plain write inside its own output slot, or a
; plain bounds-checked write inside its own string arena.
(define-fun worker-access ((idx Int) (byte Int) (addr Int) (write Bool) (atomic Bool)) Bool
  (or (and atomic (<= 0 addr) (< addr SAB_HEADER_BYTES))
      (and write (not atomic) (<= 0 byte) (< byte result) (= addr (slot-addr idx byte)))
      (and write (not atomic) (<= 0 byte) (< byte task-arena) (= addr (arena-addr idx byte)))))

(define-fun race ((th1 Int) (a1 Int) (w1 Bool) (at1 Bool)
                  (th2 Int) (a2 Int) (w2 Bool) (at2 Bool)) Bool
  (and (not (= th1 th2)) (= a1 a2) (or w1 w2) (not (and at1 at2))))

; ---- B: the batch protocol ------------------------------------------------
(declare-datatypes ((Sys 0)) ((
  (mk-sys (gen Int) (cancel Int) (next Int) (total Int) (done Int)
          (ro Int) (pcO Int) (pcW Int) (idx Int)))))
(declare-const threads Int)

; nextGen of the emitted pool: (GEN + 1) & 0x3fffffff. It flips parity and
; never produces the shutdown value -1.
; BEGIN nextgen
(define-fun next-gen ((g Int)) Int (mod (+ g 1) 1073741824))
; END nextgen
; nextGen of pool.ts: wraps at an even bound and keeps the parity flip.
(define-const GEN_WRAP Int 2147483632)
(define-fun next-gen-pkg ((g Int)) Int
  (ite (>= g GEN_WRAP) (ite (= (mod g 2) 0) 1 2) (+ g 1)))

(define-fun even ((g Int)) Bool (= (mod g 2) 0))
(define-fun ready ((s Sys)) Int (+ (ro s) (ite (= (pcW s) 1) 1 0)))
(define-fun claiming ((s Sys)) Bool (and (<= 3 (pcW s)) (<= (pcW s) 6)))

; Owner steps.
(define-fun o-begin ((s Sys)) Sys
  (mk-sys (next-gen (gen s)) (cancel s) (next s) (total s) (done s) (ro s) 1 (pcW s) (idx s)))
; BEGIN quiesce
(define-fun o-parked-guard ((s Sys)) Bool (and (= (pcO s) 1) (>= (ready s) threads)))
; END quiesce
(define-fun o-parked ((s Sys)) Sys
  (mk-sys (gen s) (cancel s) (next s) (total s) (done s) (ro s) 2 (pcW s) (idx s)))
(define-fun o-reset ((s Sys) (count Int)) Sys
  (mk-sys (gen s) 0 0 count 0 (ro s) 3 (pcW s) (idx s)))
(define-fun o-publish ((s Sys)) Sys
  (mk-sys (next-gen (gen s)) (cancel s) (next s) (total s) (done s) (ro s) 4 (pcW s) (idx s)))
(define-fun o-finish-guard ((s Sys)) Bool (and (= (pcO s) 4) (>= (done s) (total s))))
(define-fun o-finish ((s Sys)) Sys
  (mk-sys (gen s) (cancel s) (next s) (total s) (done s) (ro s) 0 (pcW s) (idx s)))
; cancel(): a parent interrupt stores 1. It never stores 0.
(define-fun o-cancel ((s Sys)) Sys
  (mk-sys (gen s) 1 (next s) (total s) (done s) (ro s) (pcO s) (pcW s) (idx s)))

; Worker steps. (set-pc) keeps everything but the program counter.
(define-fun set-pc ((s Sys) (pc Int)) Sys
  (mk-sys (gen s) (cancel s) (next s) (total s) (done s) (ro s) (pcO s) pc (idx s)))
; BEGIN reread
(define-fun w-reread ((s Sys)) Sys
  (set-pc s (ite (and (>= (gen s) 0) (even (gen s))) 3 0)))
; END reread
(define-fun w-claim ((s Sys)) Sys
  (let ((i (claim-index (next s))))
    (mk-sys (gen s) (cancel s) (claim-next (next s)) (total s) (done s) (ro s) (pcO s)
            (ite (and (<= 0 i) (< i (total s))) 4 0) i)))
(define-fun w-poll ((s Sys)) Sys (set-pc s (ite (= (cancel s) 0) 5 6)))
; BEGIN run
(define-fun w-run ((s Sys) (fails Bool)) Sys
  (mk-sys (gen s) (ite fails 1 (cancel s)) (next s) (total s) (done s) (ro s) (pcO s) 6 (idx s)))
; END run
(define-fun w-done ((s Sys)) Sys
  (mk-sys (gen s) (cancel s) (next s) (total s) (+ (done s) 1) (ro s) (pcO s) 3 (idx s)))

; One step of worker w from its current program counter.
(define-fun w-step ((s Sys) (fails Bool)) Sys
  (ite (= (pcW s) 0) (set-pc s 1)
  (ite (= (pcW s) 1) (set-pc s 2)
  (ite (= (pcW s) 2) (w-reread s)
  (ite (= (pcW s) 3) (w-claim s)
  (ite (= (pcW s) 4) (w-poll s)
  (ite (= (pcW s) 5) (w-run s fails) (w-done s))))))))

; One step of the owner, when its guard holds.
(define-fun o-enabled ((s Sys)) Bool
  (or (= (pcO s) 0) (o-parked-guard s) (= (pcO s) 2) (= (pcO s) 3) (o-finish-guard s)))
(define-fun o-step ((s Sys) (count Int)) Sys
  (ite (= (pcO s) 0) (o-begin s)
  (ite (= (pcO s) 1) (o-parked s)
  (ite (= (pcO s) 2) (o-reset s count)
  (ite (= (pcO s) 3) (o-publish s) (o-finish s))))))

; A step of the other workers. They park and unpark freely. Outside the
; reset window they may advance NEXT and DONE and store CANCEL := 1; inside
; it (O2, O3) they touch none of the three (the guarantee, by symmetry).
(define-fun env-step ((s Sys) (n Sys)) Bool
  (and (= (gen n) (gen s)) (= (total n) (total s)) (= (pcO n) (pcO s)) (= (pcW n) (pcW s)) (= (idx n) (idx s))
       (<= 0 (ro n)) (<= (ro n) (- threads 1))
       (or (= (cancel n) (cancel s)) (= (cancel n) 1))
       (>= (done n) (done s))
       (=> (or (= (pcO s) 2) (= (pcO s) 3))
           (and (= (cancel n) (cancel s)) (= (next n) (next s)) (= (done n) (done s))))))

; The fence invariant.
(define-fun inv ((s Sys)) Bool
  (and (>= threads 1) (<= threads MAX_THREADS)
       (>= (gen s) 0) (< (gen s) 1073741824)
       (<= 0 (pcO s)) (<= (pcO s) 4) (<= 0 (pcW s)) (<= (pcW s) 6)
       (<= 0 (ro s)) (<= (ro s) (- threads 1))
       (=> (or (= (pcO s) 0) (= (pcO s) 4)) (even (gen s)))
       (=> (and (<= 1 (pcO s)) (<= (pcO s) 3)) (not (even (gen s))))
       (=> (or (= (pcO s) 2) (= (pcO s) 3)) (not (claiming s)))))

(declare-const s0 Sys)
(declare-const s1 Sys)
(declare-const s2 Sys)
(declare-const cnt Int)
(declare-const fl Bool)
(declare-const i Int)
(declare-const j Int)
(declare-const bi Int)
(declare-const bj Int)
(declare-const k1 Int)
(declare-const k2 Int)
(declare-const g Int)
(declare-const addr1 Int)
(declare-const addr2 Int)
(declare-const w1 Bool)
(declare-const w2 Bool)
(declare-const at1 Bool)
(declare-const at2 Bool)
(declare-const th1 Int)
(declare-const th2 Int)

; ---------------------------------------------------------------------------
; Sanity: the model is satisfiable and not degenerate. The checker accepts
; one body and rejects another; two tasks own distinct slots; one full batch
; runs: quiesce, reset, publish, a worker claims task 0, fails it, and the
; flag goes 0 -> 1 inside the published generation.
; ---------------------------------------------------------------------------
(push)
(echo "@check sanity model-sat-accepting-rejecting-and-cancelling sat")
(assert (= (scan-step (scan-step 0 R_LOCAL) R_SENDABLE_FN) 0))
(assert (= (scan-step (scan-step (scan-step 0 R_LOCAL) R_MUTABLE_OUTER) R_HOST_GLOBAL) 3))
(assert (and (= tasks 2) (= payload 8) (= result 8) (= arena 16) (= task-arena 16) layout-ok))
(assert (worker-access 0 3 addr1 true false))
(assert (worker-access 1 3 addr2 true false))
(assert (not (= addr1 addr2)))
(assert (= threads 1))
(define-const b0 Sys (mk-sys 0 1 5 5 5 0 0 0 0))
(define-const b1 Sys (w-step b0 false))
(define-const b2 Sys (o-step (o-step (o-step (o-step b1 2) 2) 2) 2))
(define-const b3 Sys (w-step (w-step (w-step (w-step b2 false) false) false) false))
(define-const b4 Sys (w-step b3 true))
(assert (and (inv b0) (inv b1) (inv b2) (inv b3) (inv b4)))
(assert (o-parked-guard (o-step b1 2)))
(assert (and (= (gen b2) 2) (= (cancel b2) 0) (= (next b2) 0) (= (total b2) 2) (= (pcO b2) 4)))
(assert (and (= (pcW b3) 5) (= (idx b3) 0) (= (next b3) 1)))
(assert (and (= (cancel b4) 1) (= (gen b4) (gen b3))))
(assert (= (pcW (w-step (w-step (w-step b4 false) false) false)) 6))
(check-sat)
(pop)

; ---------------------------------------------------------------------------
; 3A.1  Checker scan, base: the invariant holds before the first reference.
; ---------------------------------------------------------------------------
(push)
(assert (>= (seq.len refs) 0))
(echo "@check premise 3A.1-scan-invariant-base sat")
(check-sat)
(assert (not (scan-inv 0 0)))
(echo "@check obligation 3A.1-scan-invariant-base unsat")
(check-sat)
(pop)

; ---------------------------------------------------------------------------
; 3A.2  Checker scan, step: one iteration preserves the invariant.
; ---------------------------------------------------------------------------
(push)
(assert (scan-inv si sres))
(assert (< si (seq.len refs)))
(echo "@check premise 3A.2-scan-invariant-step sat")
(check-sat)
(assert (not (scan-inv (+ si 1) (scan-step sres (seq.nth refs si)))))
(echo "@check obligation 3A.2-scan-invariant-step unsat")
(check-sat)
(pop)

; ---------------------------------------------------------------------------
; 3A.3  Checker soundness at loop exit: an accepted body holds no reference
; to a mutable binding, to a non-sendable service or host global, or to a
; foreign/unanalyzed value. So two accepted tasks share no mutable heap cell.
; ---------------------------------------------------------------------------
(push)
(assert (scan-inv si sres))
(assert (= si (seq.len refs)))
(assert (= sres 0))
(assert (and (<= 0 sj) (< sj (seq.len refs))))
(echo "@check premise 3A.3-accepted-body-references-are-sendable sat")
(check-sat)
(assert (not (and (not (is-mutable (seq.nth refs sj)))
                  (not (is-service (seq.nth refs sj)))
                  (not (is-foreign (seq.nth refs sj))))))
(echo "@check obligation 3A.3-accepted-body-references-are-sendable unsat")
(check-sat)
(pop)

; ---------------------------------------------------------------------------
; 3A.4  Unique claims on a finite Int32 cursor. The cursor starts at 0 for
; each batch. The k-th fetch-and-add returns k: within total + threads
; claims it never wraps, two claims never return the same index, a returned
; index below total is a valid task, and every later one is out of range.
; ---------------------------------------------------------------------------
(push)
(assert (and (>= threads 1) (<= threads MAX_THREADS)))
(assert (and (>= cnt 0) (<= cnt 1073741824)))
(assert (and (<= 0 k1) (< k1 k2) (<= k2 (+ cnt threads))))
(echo "@check premise 3A.4-int32-cursor-claims-are-unique sat")
(check-sat)
(assert (not (and (= (claim-next k1) (+ k1 1))
                  (= (claim-next k2) (+ k2 1))
                  (> (claim-next k2) 0)
                  (not (= (claim-index k1) (claim-index k2)))
                  (=> (>= k1 cnt) (>= (claim-index k2) cnt))
                  (=> (< (claim-index k2) cnt) (and (<= 0 (claim-index k1)) (< (claim-index k1) cnt))))))
(echo "@check obligation 3A.4-int32-cursor-claims-are-unique unsat")
(check-sat)
(pop)

; ---------------------------------------------------------------------------
; 3A.5  Disjoint slices: distinct task indices never address the same byte,
; in the output slots or in the per-task string arenas, and a slot never
; overlaps an arena.
; ---------------------------------------------------------------------------
(push)
(assert layout-ok)
(assert (and (<= 0 i) (< i j) (< j tasks)))
(assert (and (<= 0 bi) (<= 0 bj)))
(echo "@check premise 3A.5-task-slices-are-disjoint sat")
(check-sat)
(assert (or (and (< bi result) (< bj result) (= (slot-addr i bi) (slot-addr j bj)))
            (and (< bi task-arena) (< bj task-arena) (= (arena-addr i bi) (arena-addr j bj)))
            (and (< bi result) (< bj task-arena) (= (slot-addr i bi) (arena-addr j bj)))
            (and (< bi task-arena) (< bj result) (= (arena-addr i bi) (slot-addr j bj)))
            (and (< bi result) (< bj task-arena) (= (slot-addr i bi) (arena-addr i bj)))))
(echo "@check obligation 3A.5-task-slices-are-disjoint unsat")
(check-sat)
(pop)

; ---------------------------------------------------------------------------
; 3A.6  Slices stay inside the buffer and off the control header: a string
; write through a task's arena can never reach byte 0..63.
; ---------------------------------------------------------------------------
(push)
(assert layout-ok)
(assert (and (<= 0 i) (< i tasks)))
(assert (and (<= 0 bi) (<= 0 bj) (< bi result) (< bj task-arena)))
(echo "@check premise 3A.6-task-slices-miss-header-and-stay-in-bounds sat")
(check-sat)
(assert (not (and (>= (slot-addr i bi) SAB_HEADER_BYTES)
                  (< (slot-addr i bi) arena-base)
                  (>= (arena-addr i bj) task-arena-base)
                  (>= (arena-addr i bj) (+ SAB_HEADER_BYTES (* tasks payload) (* tasks result)))
                  (< (arena-addr i bj) total-bytes)
                  (<= total-bytes INT32_MAX))))
(echo "@check obligation 3A.6-task-slices-miss-header-and-stay-in-bounds unsat")
(check-sat)
(pop)

; ---------------------------------------------------------------------------
; 3A.7  Data-race freedom on the SharedArrayBuffer: no two accesses by two
; workers running distinct task indices form a race.
; ---------------------------------------------------------------------------
(push)
(assert layout-ok)
(assert (and (<= 0 i) (< i j) (< j tasks)))
(assert (worker-access i bi addr1 w1 at1))
(assert (worker-access j bj addr2 w2 at2))
(assert (not (= th1 th2)))
(echo "@check premise 3A.7-no-data-race-between-workers sat")
(check-sat)
(assert (race th1 addr1 w1 at1 th2 addr2 w2 at2))
(echo "@check obligation 3A.7-no-data-race-between-workers unsat")
(check-sat)
(pop)

; ---------------------------------------------------------------------------
; 3B.1  Finite generation words. Both nextGen functions flip the parity,
; change the value (so a waiter on the old value wakes), stay non-negative
; (never the shutdown value) and stay inside Int32.
; ---------------------------------------------------------------------------
(push)
(assert (and (>= g 0) (<= g GEN_WRAP)))
(echo "@check premise 3B.1-generation-step-flips-parity-in-int32 sat")
(check-sat)
(assert (not (and (=> (< g 1073741824)
                      (and (not (= (even (next-gen g)) (even g))) (not (= (next-gen g) g))
                           (>= (next-gen g) 0) (< (next-gen g) 1073741824)))
                  (not (= (even (next-gen-pkg g)) (even g)))
                  (not (= (next-gen-pkg g) g))
                  (>= (next-gen-pkg g) 1) (<= (next-gen-pkg g) GEN_WRAP)
                  (= (wrap32 (next-gen-pkg g)) (next-gen-pkg g)))))
(echo "@check obligation 3B.1-generation-step-flips-parity-in-int32 unsat")
(check-sat)
(pop)

; ---------------------------------------------------------------------------
; 3B.2  The fence invariant is inductive over every interleaving: from any
; state satisfying it, a step of the owner, of worker w, or of the other
; workers satisfies it again. It holds initially (GEN 0, both at pc 0).
; ---------------------------------------------------------------------------
(push)
(assert (inv s0))
(assert (and (>= cnt 0) (env-step s0 s2)))
(echo "@check premise 3B.2-generation-fence-is-inductive sat")
(check-sat)
(assert (not (and (inv (mk-sys 0 0 0 0 0 0 0 0 0))
                  (=> (o-enabled s0) (inv (o-step s0 cnt)))
                  (inv (w-step s0 fl))
                  (inv (o-cancel s0))
                  (inv s2))))
(echo "@check obligation 3B.2-generation-fence-is-inductive unsat")
(check-sat)
(pop)

; ---------------------------------------------------------------------------
; 3B.3  No stale worker and no half-written header. While the owner rewrites
; the header (O2, O3) the generation is odd and no worker is in its claim
; loop; a worker that unparks then re-reads an odd generation and parks
; again. A worker enters the claim loop only under a published generation.
; ---------------------------------------------------------------------------
(push)
(assert (inv s0))
(echo "@check premise 3B.3-no-worker-claims-during-header-reset sat")
(check-sat)
(assert (not (and (=> (claiming s0) (or (= (pcO s0) 0) (= (pcO s0) 1) (= (pcO s0) 4)))
                  (=> (and (= (pcW s0) 2) (<= 1 (pcO s0)) (<= (pcO s0) 3)) (= (pcW (w-step s0 fl)) 0))
                  (=> (and (= (pcW s0) 2) (= (pcW (w-step s0 fl)) 3)) (even (gen s0)))
                  (=> (o-parked-guard s0) (= (pcW s0) 1)))))
(echo "@check obligation 3B.3-no-worker-claims-during-header-reset unsat")
(check-sat)
(pop)

; ---------------------------------------------------------------------------
; 3B.4  Monotonicity over the real step relation. The ONLY step that takes
; SABWordCancelFlag from 1 to 0 is the owner's reset. It runs after the
; separate generation bump (GEN odd), changes no generation, and no worker
; is polling. Every other step leaves the flag alone or stores 1.
; ---------------------------------------------------------------------------
(push)
(assert (inv s0))
(assert (>= cnt 0))
(assert (env-step s0 s2))
(assert (or (= (cancel s0) 0) (= (cancel s0) 1)))
(define-fun mono ((n Sys)) Bool
  (and (or (= (cancel n) 0) (= (cancel n) 1)) (>= (cancel n) (cancel s0))))
(echo "@check premise 3B.4-cancel-flag-is-monotone-in-generation sat")
(check-sat)
(assert (not (and (mono (w-step s0 fl))
                  (mono (o-cancel s0))
                  (mono s2)
                  (=> (and (o-enabled s0) (not (= (pcO s0) 2))) (mono (o-step s0 cnt)))
                  (=> (= (pcO s0) 2)
                      (and (not (even (gen s0))) (not (claiming s0))
                           (= (gen (o-step s0 cnt)) (gen s0)) (= (cancel (o-step s0 cnt)) 0)))
                  (=> (and (= (pcO s0) 3) (= (cancel s0) 0)) (= (cancel (o-step s0 cnt)) 0)))))
(echo "@check obligation 3B.4-cancel-flag-is-monotone-in-generation unsat")
(check-sat)
(pop)

; ---------------------------------------------------------------------------
; 3B.5  Stability (inductive step): once set inside a published batch (O4),
; the flag is still set after any two further steps that stay in the batch.
; By induction it stays set until the batch ends.
; ---------------------------------------------------------------------------
(push)
(assert (inv s0))
(assert (and (= (pcO s0) 4) (= (cancel s0) 1)))
(assert (env-step s0 s1))
(assert (env-step (w-step s1 fl) s2))
(echo "@check premise 3B.5-cancel-flag-stays-set sat")
(check-sat)
(assert (not (and (= (cancel s1) 1) (= (cancel (w-step s1 fl)) 1) (= (cancel s2) 1)
                  (= (cancel (o-cancel s2)) 1)
                  (= (gen s2) (gen s0))
                  (=> (o-enabled s2) (= (cancel (o-step s2 cnt)) 1)))))
(echo "@check obligation 3B.5-cancel-flag-stays-set unsat")
(check-sat)
(pop)

; ---------------------------------------------------------------------------
; 3B.6  Visibility: after the flag is set, a worker that polls observes 1,
; skips the task (W4 -> W6, never W5) and writes no slice; so does every
; later claim of the batch, and the batch still drains (DONE advances).
; ---------------------------------------------------------------------------
(push)
(assert (inv s0))
(assert (and (= (pcO s0) 4) (= (cancel s0) 1) (= (pcW s0) 4)))
(define-const v1 Sys (w-step s0 fl))
(define-const v2 Sys (w-step v1 fl))
(define-const v3 Sys (w-step v2 fl))
(define-const v4 Sys (w-step v3 fl))
(echo "@check premise 3B.6-every-polling-worker-observes-cancel sat")
(check-sat)
(assert (not (and (= (pcW v1) 6)
                  (= (pcW v2) 3) (= (done v2) (+ (done s0) 1))
                  (or (= (pcW v3) 0) (= (pcW v3) 4))
                  (not (= (pcW v4) 5))
                  (= (cancel v4) 1))))
(echo "@check obligation 3B.6-every-polling-worker-observes-cancel unsat")
(check-sat)
(pop)
