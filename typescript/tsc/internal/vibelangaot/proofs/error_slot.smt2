; Theorem 1 -- Error-Slot Isolation & Non-Clobbering (spec/proof-obligations.md).
;
; Two machines, both transcribed from the code, not from the spec:
;   P  packages/aot-runtime/src/rt.ts $EffectRT
;      rt = (failed, errTag, errObj, defects, di)
;      unboxed: failed, defects empty, one typed Fail in errTag/errObj
;      boxed:   defects non-empty is the whole chronological Cause
;   E  bunemit/rtlib/core.go emitted $EffectRT (Methods)
;      em = (failed, errTag, obj, pay, defects)
;      obj is the boxed error object (NO_ERROR after an inline register
;      throw), pay the inline payload register a catch arm loads directly.
;      clear() resets only failed/errTag: obj and defects go stale.
; di is a GHOST index: the position in reasons(rt) of the primary reason.
; The class rule (both runtimes): primary = first Die, else first Interrupt,
; else first Fail. So errTag > 0 exactly when every reason is a typed Fail,
; which is when a typed catch may run. Typed tags are > 0; DIE = -1,
; INTERRUPT = -2.
;
; Every (check-sat) is announced by an (echo "@check <kind> <id> <expect>")
; line. verify.go matches Z3's stdout against these announcements strictly.
(declare-datatypes ((Reason 0)) ((
  (Fail (failTag Int) (failVal Int))
  (Die (dieVal Int))
  (Interrupt (fiberId Int)))))
(declare-datatypes ((Rt 0)) ((
  (mk-rt (failed Bool) (errTag Int) (errObj Int) (defects (Seq Reason)) (di Int)))))
(declare-datatypes ((Obj 0)) (((mk-obj (otag Int) (oval Int)))))
(declare-datatypes ((Em 0)) ((
  (mk-em (efailed Bool) (etag Int) (obj Obj) (pay Int) (edefects (Seq Reason))))))

(define-const DIE Int (- 1))
(define-const INT Int (- 2))
(define-const NONE Int 0)
(define-const nil (Seq Reason) (as seq.empty (Seq Reason)))
(define-const NO_ERROR Obj (mk-obj 0 0))
(define-fun lower ((t Int)) Bool (or (= t DIE) (= t INT)))
(define-fun rank ((r Reason)) Int (ite ((_ is Die) r) 3 (ite ((_ is Interrupt) r) 2 1)))
(define-fun len ((s (Seq Reason))) Int (seq.len s))

; ---- P: rt.ts -------------------------------------------------------------
(define-fun reasons ((rt Rt)) (Seq Reason)
  (ite (not (failed rt)) nil
       (ite (> (len (defects rt)) 0) (defects rt) (seq.unit (Fail (errTag rt) (errObj rt))))))
(define-fun after ((rt Rt) (r Reason)) (Seq Reason) (seq.++ (reasons rt) (seq.unit r)))

; BEGIN fail
(define-fun rt-fail ((rt Rt) (t Int) (v Int)) Rt
  (ite (not (failed rt)) (mk-rt true t v (defects rt) 0)
       (mk-rt true (errTag rt) (errObj rt) (after rt (Fail t v)) (di rt))))
; END fail

; BEGIN die
(define-fun rt-die ((rt Rt) (d Int)) Rt
  (ite (not (failed rt)) (mk-rt true DIE d (seq.unit (Die d)) 0)
       (ite (not (= (errTag rt) DIE))
            (mk-rt true DIE d (after rt (Die d)) (len (reasons rt)))
            (mk-rt true (errTag rt) (errObj rt) (after rt (Die d)) (di rt)))))
; END die

(define-fun rt-interrupt ((rt Rt) (f Int)) Rt
  (ite (not (failed rt)) (mk-rt true INT 0 (seq.unit (Interrupt f)) 0)
       (ite (not (lower (errTag rt)))
            (mk-rt true INT 0 (after rt (Interrupt f)) (len (reasons rt)))
            (mk-rt true (errTag rt) (errObj rt) (after rt (Interrupt f)) (di rt)))))

(define-fun rt-clear ((rt Rt)) Rt (mk-rt false NONE 0 nil 0))

; saveError: a snapshot of the live registers (defects is never mutated in
; place, so sharing the array is a snapshot). failed == 0 gives $NO_SAVED.
(define-fun rt-save ((rt Rt)) Rt
  (ite (failed rt) (mk-rt true (errTag rt) (errObj rt) (defects rt) (di rt)) (mk-rt false NONE 0 nil 0)))

; restoreError: four register writes from the snapshot (defects sliced).
; BEGIN restore
(define-fun rt-restore ((rt Rt) (s Rt)) Rt
  (mk-rt (failed s) (errTag s) (errObj s) (defects s) (di s)))
; END restore

; mergeFailure(other): other happened first. The rt.ts condition verbatim:
; the earlier failure stays primary unless the later one outranks it.
; BEGIN other-wins
(define-fun other-wins ((ot Int) (tt Int)) Bool
  (or (= ot DIE) (not (lower tt)) (and (= ot INT) (not (= tt DIE)))))
; END other-wins
; BEGIN merge
(define-fun rt-merge ((rt Rt) (o Rt)) Rt
  (ite (not (failed o)) rt
  (ite (not (failed rt)) (rt-restore rt o)
       (mk-rt true
              (ite (other-wins (errTag o) (errTag rt)) (errTag o) (errTag rt))
              (ite (other-wins (errTag o) (errTag rt)) (errObj o) (errObj rt))
              (seq.++ (reasons o) (reasons rt))
              (ite (other-wins (errTag o) (errTag rt)) (di o) (+ (len (reasons o)) (di rt)))))))
; END merge

; Registers name reason r.
(define-fun names ((tag Int) (val Int) (r Reason)) Bool
  (ite ((_ is Fail) r) (and (= tag (failTag r)) (= val (failVal r)) (> tag 0))
       (ite ((_ is Die) r) (and (= tag DIE) (= val (dieVal r))) (and (= tag INT) (= val 0)))))

; The representation invariant at a Skolem index j (it holds for all j).
(define-fun inv-at ((rt Rt) (j Int)) Bool
  (let ((R (reasons rt)) (w (di rt)))
    (and (=> (not (failed rt)) (and (= (errTag rt) NONE) (= (defects rt) nil)))
         (=> (and (failed rt) (= (defects rt) nil)) (> (errTag rt) 0))
         (=> (and (<= 0 j) (< j (len R)) ((_ is Fail) (seq.nth R j))) (> (failTag (seq.nth R j)) 0))
         (=> (failed rt)
             (and (<= 0 w) (< w (len R))
                  (names (errTag rt) (errObj rt) (seq.nth R w))
                  (=> (and (<= 0 j) (< j (len R))) (<= (rank (seq.nth R j)) (rank (seq.nth R w))))
                  (=> (and (<= 0 j) (< j w)) (< (rank (seq.nth R j)) (rank (seq.nth R w)))))))))

; ---- E: bunemit/rtlib/core.go ---------------------------------------------
; error(): an inline throw left obj stale; rebuild it and drop the log.
; BEGIN box
(define-fun em-box ((e Em)) Em
  (ite (and (efailed e) (not (= (otag (obj e)) (etag e))))
       (mk-em true (etag e) (mk-obj (etag e) (pay e)) (pay e) nil) e))
; END box
(define-fun em-reasons ((e Em)) (Seq Reason)
  (let ((b (em-box e)))
    (ite (not (efailed e)) nil
         (ite (> (len (edefects b)) 0) (edefects b) (seq.unit (Fail (etag b) (oval (obj b))))))))
(define-fun em-after ((e Em) (r Reason)) (Seq Reason) (seq.++ (em-reasons e) (seq.unit r)))
(define-fun em-fail ((e Em) (t Int) (v Int)) Em
  (ite (efailed e)
       (mk-em true (etag e) (obj (em-box e)) (pay e) (em-after e (Fail t v)))
       (mk-em true t (mk-obj t v) v nil)))
; emitZeroAllocFail (stmt.go): only on the success path (not failed).
(define-fun em-throw ((e Em) (t Int) (v Int)) Em (mk-em true t NO_ERROR v (edefects e)))
(define-fun em-die ((e Em) (d Int)) Em
  (ite (not (efailed e)) (mk-em true DIE (mk-obj DIE d) (pay e) (seq.unit (Die d)))
       (ite (= (etag e) DIE) (mk-em true DIE (obj (em-box e)) (pay e) (em-after e (Die d)))
            (mk-em true DIE (mk-obj DIE d) (pay e) (em-after e (Die d))))))
(define-fun em-interrupt ((e Em) (f Int)) Em
  (ite (not (efailed e)) (mk-em true INT (mk-obj INT 0) (pay e) (seq.unit (Interrupt f)))
       (ite (<= (etag e) 0) (mk-em true (etag e) (obj (em-box e)) (pay e) (em-after e (Interrupt f)))
            (mk-em true INT (mk-obj INT 0) (pay e) (em-after e (Interrupt f))))))
(define-fun em-clear ((e Em)) Em (mk-em false NONE (obj e) (pay e) (edefects e)))
; saveError() calls error() first; the snapshot is taken from the boxed state.
(define-fun em-saved ((e Em)) Em
  (ite (efailed e) (em-box e) (mk-em false NONE NO_ERROR 0 nil)))
; restoreError: register writes, then unbox(saved.errObj) rewrites the inline
; payload registers of a typed error object.
; BEGIN em-restore
(define-fun em-restore ((e Em) (s Em)) Em
  (mk-em (efailed s) (etag s) (obj s)
         (ite (and (efailed s) (> (otag (obj s)) 0)) (oval (obj s)) (pay e)) (edefects s)))
; END em-restore
(define-fun em-merge ((e Em) (s Em)) Em
  (ite (not (efailed s)) e
  (ite (not (efailed e)) (em-restore e s)
       (let ((b (em-box e))
             (m (seq.++ (ite (> (len (edefects s)) 0) (edefects s) (seq.unit (Fail (etag s) (oval (obj s)))))
                        (em-reasons e))))
         (ite (or (= (etag s) DIE) (> (etag e) 0) (and (= (etag s) INT) (not (= (etag e) DIE))))
              (mk-em true (etag s) (obj s) (ite (> (otag (obj s)) 0) (oval (obj s)) (pay b)) m)
              (mk-em true (etag e) (obj b) (pay b) m))))))

; Simulation: em implements rt. A catch arm reads etag and, for a typed
; error, the payload register pay; the reason log is the Cause.
(define-fun sim ((rt Rt) (e Em)) Bool
  (and (= (failed rt) (efailed e)) (= (errTag rt) (etag e))
       (= (reasons rt) (em-reasons e))
       (=> (and (failed rt) (> (errTag rt) 0))
           (and (= (pay e) (errObj rt)) (=> (= (otag (obj e)) (etag e)) (= (oval (obj e)) (pay e)))))
       (=> (and (failed rt) (lower (errTag rt))) (= (obj e) (mk-obj (errTag rt) (errObj rt))))))

(declare-const rt0 Rt)
(declare-const rt1 Rt)
(declare-const em0 Em)
(declare-const em1 Em)
(declare-const tA Int)
(declare-const vA Int)
(declare-const tB Int)
(declare-const vB Int)
(declare-const d1 Int)
(declare-const f1 Int)
(declare-const j Int)

; ---------------------------------------------------------------------------
; Sanity: rt.ts trace vectors. Fail(A);Fail(B) keeps A primary with Cause
; [A,B]; a Die outranks an earlier or later Fail; a Die outranks an earlier
; Interrupt; an Interrupt outranks an earlier Fail.
; ---------------------------------------------------------------------------
(push)
(echo "@check sanity model-sat-rt-ts-trace-vectors sat")
(assert (and (> tA 0) (> tB 0) (not (= vA vB))))
(define-const s-ab Rt (rt-fail (rt-fail (rt-clear rt0) tA vA) tB vB))
(assert (and (= (errTag s-ab) tA) (= (errObj s-ab) vA) (= (di s-ab) 0)))
(assert (= (reasons s-ab) (seq.++ (seq.unit (Fail tA vA)) (seq.unit (Fail tB vB)))))
(assert (= (errTag (rt-fail (rt-die (rt-clear rt0) d1) tA vA)) DIE))
(assert (= (errTag (rt-die (rt-fail (rt-clear rt0) tA vA) d1)) DIE))
(assert (= (errTag (rt-die (rt-interrupt (rt-clear rt0) f1) d1)) DIE))
(assert (= (errTag (rt-interrupt (rt-fail (rt-clear rt0) tA vA) f1)) INT))
(assert (= (etag (em-die (em-fail (em-clear em0) tA vA) d1)) DIE))
(assert (= (em-reasons (em-fail (em-fail (em-clear em0) tA vA) tB vB)) (reasons s-ab)))
(check-sat)
(pop)

; ---------------------------------------------------------------------------
; 1B.1  The class-rule invariant is inductive: from any state satisfying it,
; fail, die and interrupt keep the registers naming the leftmost reason of
; the highest class in reasons(rt). clear trivially re-establishes it.
; cat-nth is lemma 1B.2a below, proved for arbitrary sequences.
; ---------------------------------------------------------------------------
(define-fun cat-nth ((E (Seq Reason)) (L (Seq Reason)) (x Int)) Bool
  (and (=> (and (<= 0 x) (< x (len E))) (= (seq.nth (seq.++ E L) x) (seq.nth E x)))
       (=> (and (<= (len E) x) (< x (+ (len E) (len L))))
           (= (seq.nth (seq.++ E L) x) (seq.nth L (- x (len E)))))))
(push)
(assert (> tA 0))
(assert (inv-at rt0 j))
(assert (cat-nth (reasons rt0) (seq.unit (Fail tA vA)) j))
(echo "@check premise 1B.1a-fail-keeps-class-rule sat")
(check-sat)
(assert (not (inv-at (rt-fail rt0 tA vA) j)))
(echo "@check obligation 1B.1a-fail-keeps-class-rule unsat")
(check-sat)
(pop)
(push)
(assert (> tA 0))
(assert (inv-at rt0 j))
(assert (cat-nth (reasons rt0) (seq.unit (Die d1)) j))
(echo "@check premise 1B.1b-die-keeps-class-rule sat")
(check-sat)
(assert (not (inv-at (rt-die rt0 d1) j)))
(echo "@check obligation 1B.1b-die-keeps-class-rule unsat")
(check-sat)
(pop)
(push)
(assert (> tA 0))
(assert (inv-at rt0 j))
(assert (cat-nth (reasons rt0) (seq.unit (Interrupt f1)) j))
(echo "@check premise 1B.1c-interrupt-keeps-class-rule sat")
(check-sat)
(assert (not (inv-at (rt-interrupt rt0 f1) j)))
(echo "@check obligation 1B.1c-interrupt-keeps-class-rule unsat")
(check-sat)
(pop)

; ---------------------------------------------------------------------------
; 1B.2  mergeFailure keeps the class rule on arbitrary logs (other earlier).
; Lemma 1B.2a (indexing a concatenation) is proved first for arbitrary
; sequences; 1B.2b uses three instances of it. j and j - |reasons other|
; instantiate the invariant hypothesis at both halves.
; ---------------------------------------------------------------------------
(push)
(declare-const sE (Seq Reason))
(declare-const sL (Seq Reason))
(assert (and (> (len sE) 0) (> (len sL) 0)))
(echo "@check premise 1B.2a-concatenation-indexing sat")
(check-sat)
(assert (not (cat-nth sE sL j)))
(echo "@check obligation 1B.2a-concatenation-indexing unsat")
(check-sat)
(pop)
(push)
(define-const E (Seq Reason) (reasons rt0))
(define-const L (Seq Reason) (reasons rt1))
(assert (and (cat-nth E L j) (cat-nth E L (di rt0)) (cat-nth E L (+ (len E) (di rt1)))))
(assert (inv-at rt0 j))
(assert (inv-at rt1 (- j (len E))))
(echo "@check premise 1B.2b-merge-keeps-class-rule sat")
(check-sat)
(assert (not (inv-at (rt-merge rt1 (rt-save rt0)) j)))
(echo "@check obligation 1B.2b-merge-keeps-class-rule unsat")
(check-sat)
(pop)

; ---------------------------------------------------------------------------
; 1B.3  Merge completeness and chronology on arbitrary logs, at Skolem j.
; ---------------------------------------------------------------------------
(push)
(define-const m3 Rt (rt-merge rt1 (rt-save rt0)))
(assert (and (failed rt0) (failed rt1) (<= 0 j) (< j (len (reasons m3)))))
(echo "@check premise 1B.3-merge-is-complete-and-chronological sat")
(check-sat)
(assert (not (and (= (len (reasons m3)) (+ (len (reasons rt0)) (len (reasons rt1))))
                  (ite (< j (len (reasons rt0)))
                       (= (seq.nth (reasons m3) j) (seq.nth (reasons rt0) j))
                       (= (seq.nth (reasons m3) j) (seq.nth (reasons rt1) (- j (len (reasons rt0)))))))))
(echo "@check obligation 1B.3-merge-is-complete-and-chronological unsat")
(check-sat)
(pop)

; ---------------------------------------------------------------------------
; 1B.4  Merge class vectors: a later Fail never outranks an earlier Die; Die
; outranks Interrupt; of two reasons of one class the earlier wins; body
; [r1] + finalizer [r2] keeps both, and a finalizer Die becomes primary.
; ---------------------------------------------------------------------------
(push)
(assert (and (> tA 0) (> tB 0)))
(define-const c-clean Rt (rt-clear rt0))
(echo "@check premise 1B.4-merge-class-vectors sat")
(check-sat)
(assert (not (and
  (= (errTag (rt-merge (rt-fail c-clean tB vB) (rt-save (rt-die c-clean d1)))) DIE)
  (= (errObj (rt-merge (rt-fail c-clean tB vB) (rt-save (rt-die c-clean d1)))) d1)
  (= (errTag (rt-merge (rt-die c-clean d1) (rt-save (rt-interrupt c-clean f1)))) DIE)
  (= (errTag (rt-merge (rt-interrupt c-clean f1) (rt-save (rt-fail c-clean tA vA)))) INT)
  (= (errObj (rt-merge (rt-fail c-clean tB vB) (rt-save (rt-fail c-clean tA vA)))) vA)
  (= (errTag (rt-merge (rt-die c-clean d1) (rt-save (rt-fail c-clean tA vA)))) DIE)
  (= (reasons (rt-merge (rt-die c-clean d1) (rt-save (rt-fail c-clean tA vA))))
     (seq.++ (seq.unit (Fail tA vA)) (seq.unit (Die d1)))))))
(echo "@check obligation 1B.4-merge-class-vectors unsat")
(check-sat)
(pop)

; ---------------------------------------------------------------------------
; 1B.5  Unboxed and boxed agree: one typed failure stored either way has the
; same reasons, and every operation keeps the two observably equal.
; ---------------------------------------------------------------------------
(push)
(define-const u Rt (mk-rt true tA vA nil 0))
(define-const b Rt (mk-rt true tA vA (seq.unit (Fail tA vA)) 0))
(define-fun obs ((x Rt)) (Seq Reason) (reasons x))
(define-fun same ((x Rt) (y Rt)) Bool
  (and (= (failed x) (failed y)) (= (errTag x) (errTag y)) (= (errObj x) (errObj y)) (= (obs x) (obs y))))
(assert (and (> tA 0) (> tB 0)))
(echo "@check premise 1B.5-unboxed-and-boxed-agree sat")
(check-sat)
(assert (not (and (same u b) (same (rt-fail u tB vB) (rt-fail b tB vB)) (same (rt-die u d1) (rt-die b d1))
                  (same (rt-interrupt u f1) (rt-interrupt b f1))
                  (same (rt-merge rt1 (rt-save u)) (rt-merge rt1 (rt-save b)))
                  (same (rt-merge u (rt-save rt1)) (rt-merge b (rt-save rt1))))))
(echo "@check obligation 1B.5-unboxed-and-boxed-agree unsat")
(check-sat)
(pop)

; ---------------------------------------------------------------------------
; 1B.6  The emitted runtime simulates rt.ts on every operation, from any
; related pair: fail, inline throw (success path), die, interrupt, clear,
; save/restore and merge.
; ---------------------------------------------------------------------------
(push)
(assert (and (> tA 0) (sim rt0 em0) (sim rt1 em1) (inv-at rt0 0) (inv-at rt1 0)))
(echo "@check premise 1B.6-emitted-runtime-simulates-rt-ts sat")
(check-sat)
(assert (not (and (sim (rt-fail rt0 tA vA) (em-fail em0 tA vA))
                  (=> (not (failed rt0)) (sim (rt-fail rt0 tA vA) (em-throw em0 tA vA)))
                  (sim (rt-die rt0 d1) (em-die em0 d1))
                  (sim (rt-interrupt rt0 f1) (em-interrupt em0 f1))
                  (sim (rt-clear rt0) (em-clear em0))
                  (sim (rt-restore rt1 (rt-save rt0)) (em-restore em1 (em-saved em0)))
                  (sim (rt-merge rt1 (rt-save rt0)) (em-merge em1 (em-saved em0))))))
(echo "@check obligation 1B.6-emitted-runtime-simulates-rt-ts unsat")
(check-sat)
(pop)

; ---------------------------------------------------------------------------
; 1A.1  Nested catch, both runtimes, from ANY outer failure (boxed or not).
; Save, clear, the inner region fails twice and its catch clears, restore:
; the outer registers, payload register and full Cause come back.
; ---------------------------------------------------------------------------
(push)
(define-const p-in Rt (rt-clear (rt-fail (rt-fail (rt-clear rt0) tB vB) tA vB)))
(define-const p-out Rt (rt-restore p-in (rt-save rt0)))
(define-const e-sv Em (em-saved em0))
(define-const e-in Em (em-clear (em-fail (em-throw (em-clear e-sv) tB vB) tA vB)))
(define-const e-out Em (em-restore e-in e-sv))
(assert (and (> tA 0) (> tB 0) (failed rt0) (sim rt0 em0) (inv-at rt0 0)))
(echo "@check premise 1A.1-nested-catch-preserves-outer sat")
(check-sat)
(assert (not (and (= (errTag p-out) (errTag rt0)) (= (errObj p-out) (errObj rt0))
                  (= (reasons p-out) (reasons rt0))
                  (sim p-out e-out) (= (etag e-out) (errTag rt0)) (= (em-reasons e-out) (reasons rt0)))))
(echo "@check obligation 1A.1-nested-catch-preserves-outer unsat")
(check-sat)
(pop)

; ---------------------------------------------------------------------------
; 1A.2  Same-tag clobber hazard of the emitted inline registers: the outer
; and inner throws share tag tA, so the inner throw overwrites pay. The
; handler arm still reads the outer payload after restore.
; ---------------------------------------------------------------------------
(push)
(define-const h-out Em (em-throw (em-clear em0) tA vA))
(define-const h-sv Em (em-saved h-out))
(define-const h-back Em (em-restore (em-clear (em-throw (em-clear h-sv) tA vB)) h-sv))
(assert (and (> tA 0) (not (= vA vB))))
(echo "@check premise 1A.2-restore-reloads-payload-registers sat")
(check-sat)
(assert (not (and (= (pay h-back) vA) (= (etag h-back) tA)
                  (= (em-reasons h-back) (seq.unit (Fail tA vA))))))
(echo "@check obligation 1A.2-restore-reloads-payload-registers unsat")
(check-sat)
(pop)

; ---------------------------------------------------------------------------
; 1A.3  Finalizer that fails and clears inside a nested region, then fails
; again, exits through merge: no outer reason is dropped, the outer primary
; stays primary (a later Fail outranks nothing), both runtimes agree.
; ---------------------------------------------------------------------------
(push)
(define-const n-acc Rt (rt-save rt0))
(define-const n-fin Rt (rt-fail (rt-clear (rt-die (rt-clear rt0) d1)) tB vB))
(define-const n-out Rt (rt-merge n-fin n-acc))
(define-const n-esv Em (em-saved em0))
(define-const n-eout Em (em-merge (em-fail (em-clear (em-die (em-clear n-esv) d1)) tB vB) n-esv))
(assert (and (> tB 0) (failed rt0) (sim rt0 em0) (inv-at rt0 j) (inv-at rt0 0)))
(echo "@check premise 1A.3-nested-clear-then-merge-drops-no-defect sat")
(check-sat)
(assert (not (and (= (reasons n-out) (seq.++ (reasons rt0) (seq.unit (Fail tB vB))))
                  (= (errTag n-out) (errTag rt0)) (= (errObj n-out) (errObj rt0))
                  (inv-at n-out j)
                  (sim n-out n-eout))))
(echo "@check obligation 1A.3-nested-clear-then-merge-drops-no-defect unsat")
(check-sat)
(pop)

; ---------------------------------------------------------------------------
; 1A.4  Clean recovery: a nested catch leaves no residue in either runtime,
; even though the emitted clear leaves obj and defects stale.
; ---------------------------------------------------------------------------
(push)
(define-const r-e Em (em-clear (em-die (em-fail em0 tA vA) d1)))
(assert (and (> tA 0) (> tB 0)))
(echo "@check premise 1A.4-inner-recovery-leaves-no-residue sat")
(check-sat)
(assert (not (and (= (reasons (rt-clear (rt-die (rt-fail rt0 tA vA) d1))) nil)
                  (= (em-reasons r-e) nil)
                  (= (em-reasons (em-throw r-e tB vB)) (seq.unit (Fail tB vB)))
                  (= (em-reasons (em-saved (em-throw r-e tB vB))) (seq.unit (Fail tB vB))))))
(echo "@check obligation 1A.4-inner-recovery-leaves-no-residue unsat")
(check-sat)
(pop)
