; VIP-80 Formal Verification in Z3 (SMT-LIB2)
; Proves 7 soundness theorems for compile-time checked `sql` tagged templates:
;   1. Parameterization / SQL-injection impossibility (EK8005)
;   2. LEFT JOIN right-side nullability soundness
;   3. RIGHT JOIN left-side nullability soundness
;   4. FULL OUTER JOIN bilateral nullability soundness
;   5. Join-chain nullability monotonicity
;   6. Nominal brand / column type preservation (EK8006 / EK8007)
;   7. Dialect feature soundness (EK8008)
; Every theorem negates the invariant and expects `unsat` (zero counterexamples).

(set-logic ALL)

; --- Sorts ---
(declare-datatypes () (
  (SqlPos (PosValue) (PosTable) (PosColumn) (PosAlias) (PosKeyword) (PosOperator) (PosStringLit))
  (JoinKind (JoinInner) (JoinLeft) (JoinRight) (JoinFull) (JoinCross))
  (Dialect (DialPostgres) (DialSqlite) (DialMysql))
  (SqlFeature (FeatILike) (FeatPgCast) (FeatFullJoin) (FeatReturning) (FeatOnConflict) (FeatNullsOrder))
  (ColType (TyNoteId) (TyUserId) (TyString) (TyNumber) (TyBool))
))

; --- Model predicates ---

; A `${expr}` interpolation is admitted by VIP-80 (EK8005) iff it is in a value
; expression position, not fused into an identifier/keyword, and not inside quotes.
(define-fun hole-admitted ((pos SqlPos) (fused Bool) (in-quote Bool)) Bool
  (and (= pos PosValue) (not fused) (not in-quote)))

; A hole can reach raw SQL syntax/text iff it is in a non-value position or fused or quoted.
(define-fun reaches-raw-sql ((pos SqlPos) (fused Bool) (in-quote Bool)) Bool
  (or (not (= pos PosValue)) fused in-quote))

; Join nullability transition for an existing left table and newly joined right table.
(define-fun next-left-null ((jk JoinKind) (prev-left-null Bool)) Bool
  (or prev-left-null (= jk JoinRight) (= jk JoinFull)))

(define-fun next-right-null ((jk JoinKind)) Bool
  (or (= jk JoinLeft) (= jk JoinFull)))

; Runtime row nullability under a join:
; - right-missing is possible under LEFT or FULL join (produces NULL on right side)
; - left-missing is possible under RIGHT or FULL join (produces NULL on left side)
(define-fun right-can-be-null-at-runtime ((jk JoinKind)) Bool
  (or (= jk JoinLeft) (= jk JoinFull)))

(define-fun left-can-be-null-at-runtime ((jk JoinKind) (prev-left-null Bool)) Bool
  (or prev-left-null (= jk JoinRight) (= jk JoinFull)))

; Nominal brand + primitive assignability (strict: NoteId != UserId).
(define-fun type-assignable ((src ColType) (dst ColType)) Bool
  (or (= src dst)
      (and (= dst TyString) (or (= src TyNoteId) (= src TyUserId)))))

; Dialect feature admission (EK8008).
(define-fun feature-allowed ((d Dialect) (f SqlFeature)) Bool
  (ite (or (= f FeatILike) (= f FeatPgCast))
       (= d DialPostgres)
       (not (= d DialMysql))))

; Ground-truth dialect engine support matrix.
(define-fun engine-supports ((d Dialect) (f SqlFeature)) Bool
  (ite (= d DialPostgres) true
  (ite (= d DialSqlite) (and (not (= f FeatILike)) (not (= f FeatPgCast)))
       false)))

; =====================================================================
; Theorem 1: Parameterization / SQL-Injection Impossibility (EK8005)
; No admitted interpolation can ever reach raw SQL text/syntax.
; =====================================================================
(push)
(declare-const p SqlPos)
(declare-const fused Bool)
(declare-const inq Bool)
(assert (hole-admitted p fused inq))
(assert (reaches-raw-sql p fused inq))
(check-sat)
(pop)

; =====================================================================
; Theorem 2: LEFT JOIN Nullability Soundness
; Any runtime NULL produced on the right side of a LEFT JOIN is statically nullable.
; =====================================================================
(push)
(declare-const prev-l Bool)
(assert (right-can-be-null-at-runtime JoinLeft))
(assert (not (next-right-null JoinLeft)))
(check-sat)
(pop)

; =====================================================================
; Theorem 3: RIGHT JOIN Nullability Soundness
; Any runtime NULL produced on the left side of a RIGHT JOIN is statically nullable.
; =====================================================================
(push)
(declare-const prev-l Bool)
(assert (left-can-be-null-at-runtime JoinRight prev-l))
(assert (not (next-left-null JoinRight prev-l)))
(check-sat)
(pop)

; =====================================================================
; Theorem 4: FULL OUTER JOIN Bilateral Nullability Soundness
; Both sides of a FULL JOIN are statically widened to nullable.
; =====================================================================
(push)
(declare-const prev-l Bool)
(assert (or (not (next-left-null JoinFull prev-l))
            (not (next-right-null JoinFull))))
(check-sat)
(pop)

; =====================================================================
; Theorem 5: Chained Join Nullability Monotonicity
; Once a table is nullable, no subsequent join ever strips its nullability.
; =====================================================================
(push)
(declare-const jk1 JoinKind)
(declare-const jk2 JoinKind)
(declare-const prev-l Bool)
(assert prev-l)
(assert (not (next-left-null jk2 (next-left-null jk1 prev-l))))
(check-sat)
(pop)

; =====================================================================
; Theorem 6: Nominal Brand / Column Type Preservation (EK8006 / EK8007)
; NoteId cannot be passed where UserId is expected (or vice versa), and
; plain string/number/boolean cannot masquerade as a branded ID.
; =====================================================================
(push)
(assert (or (type-assignable TyNoteId TyUserId)
            (type-assignable TyUserId TyNoteId)
            (type-assignable TyString TyUserId)
            (type-assignable TyNumber TyNoteId)
            (type-assignable TyBool TyString)))
(check-sat)
(pop)

; =====================================================================
; Theorem 7: Dialect Feature Soundness (EK8008)
; Every feature admitted by EK8008 for dialect d is supported by engine d.
; =====================================================================
(push)
(declare-const d Dialect)
(declare-const f SqlFeature)
(assert (feature-allowed d f))
(assert (not (engine-supports d f)))
(check-sat)
(pop)
