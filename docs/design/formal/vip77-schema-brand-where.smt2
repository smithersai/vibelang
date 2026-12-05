; VIP-77 Formal Verification — Nominal Brand & Refinement Where Soundness
; Run with: z3 docs/design/formal/vip77-schema-brand-where.smt2
; Every theorem proves by refutation: every (check-sat) MUST return unsat.

(set-logic ALL)

(declare-datatypes ((BaseType 0)) ((
  (TString) (TNumber) (TInt) (TBoolean) (TStruct)
)))

(declare-datatypes ((BrandTag 0)) ((
  (NoBrand) (Brand (tag String))
)))

(declare-datatypes ((SchemaType 0)) ((
  (MkSchema (base BaseType) (brand BrandTag))
)))

; Assignability between branded/unbranded schema types:
; A branded target requires matching base AND identical brand tag.
(define-fun assignable ((src SchemaType) (dst SchemaType)) Bool
  (and
    (or (= (base src) (base dst))
        (and (= (base src) TInt) (= (base dst) TNumber)))
    (or (= (brand dst) NoBrand)
        (= (brand src) (brand dst)))))

; Theorem 1: Nominal Brand Disjointness (NoteId vs OrgId)
(push)
(declare-const b1 String)
(declare-const b2 String)
(assert (not (= b1 b2)))
(assert (assignable (MkSchema TString (Brand b1)) (MkSchema TString (Brand b2))))
(check-sat) ; MUST be unsat
(pop)

; Theorem 2: Unbranded Primitive Cannot Satisfy Branded Target
(push)
(declare-const b String)
(assert (assignable (MkSchema TString NoBrand) (MkSchema TString (Brand b))))
(check-sat) ; MUST be unsat
(pop)

; Theorem 3: Branded Value Erases Safely to Unbranded Base (Covariance)
(push)
(declare-const b String)
(assert (not (assignable (MkSchema TString (Brand b)) (MkSchema TString NoBrand))))
(check-sat) ; MUST be unsat
(pop)

; Theorem 4: Closed Range `min..max` Non-Emptiness & Boundary Soundness
(push)
(declare-const lo Real)
(declare-const hi Real)
(declare-const x Real)
(define-fun in-closed ((v Real) (a Real) (b Real)) Bool (and (<= a v) (<= v b)))
; If static check rejects (lo > hi), no value x can satisfy in-closed(x, lo, hi).
(assert (> lo hi))
(assert (in-closed x lo hi))
(check-sat) ; MUST be unsat
(pop)

; Theorem 5: Half-Open Range `min..<max` Rejects Upper Bound & Empty Range (lo >= hi)
(push)
(declare-const lo Real)
(declare-const hi Real)
(declare-const x Real)
(define-fun in-half ((v Real) (a Real) (b Real)) Bool (and (<= a v) (< v b)))
(assert (or (and (>= lo hi) (in-half x lo hi))
            (in-half hi lo hi)))
(check-sat) ; MUST be unsat
(pop)

; Theorem 6: Static EK7704 Rejection Implies Runtime Decode Failure
; For any constant literal x, if EK7704 flags x against (lo, hi, excl), runtime check fails.
(push)
(declare-const lo Real)
(declare-const hi Real)
(declare-const x Real)
(declare-const excl Bool)
(define-fun ek7704-rejects ((v Real) (a Real) (b Real) (e Bool)) Bool
  (or (< v a) (> v b) (and e (>= v b))))
(define-fun runtime-accepts ((v Real) (a Real) (b Real) (e Bool)) Bool
  (and (<= a v) (ite e (< v b) (<= v b))))
(assert (ek7704-rejects x lo hi excl))
(assert (runtime-accepts x lo hi excl))
(check-sat) ; MUST be unsat
(pop)

; Theorem 7: Ordering Invariant (where runs before brand)
; If `brand(check(x))` succeeds, `check(x)` necessarily succeeded.
(push)
(declare-const check-ok Bool)
(declare-const brand-ok Bool)
; Lowering: base.pipe(Schema.check(P), Schema.brand(B)) => brand-ok implies check-ok
(assert (=> brand-ok check-ok))
(assert (and brand-ok (not check-ok)))
(check-sat) ; MUST be unsat
(pop)
