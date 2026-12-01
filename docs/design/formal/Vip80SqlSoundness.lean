/-
  VIP-80 Formal Verification in Lean 4:
  Compile-Time Checked `sql` Tagged Templates Soundness

  Machine-checked with zero `sorry`s (`lean docs/design/formal/Vip80SqlSoundness.lean`).
  Complements the SMT-LIB2 Z3 proof in `docs/design/formal/vip80-sql-soundness.smt2`.
-/

namespace Vip80SqlSoundness

inductive SqlPosition where
  | value
  | tableName
  | columnName
  | alias
  | keyword
  | operator
  | quotedLiteral
  deriving DecidableEq, Repr

inductive JoinKind where
  | inner
  | left
  | right
  | full
  | cross
  deriving DecidableEq, Repr

inductive Dialect where
  | postgres
  | sqlite
  | mysql
  deriving DecidableEq, Repr

inductive SqlFeature where
  | ilike
  | pgCast
  | fullJoin
  | returning
  | onConflict
  | nullsOrder
  deriving DecidableEq, Repr

inductive BaseType where
  | string
  | number
  | bool
  | branded (tag : String) (underlying : BaseType)
  deriving DecidableEq, Repr

structure ColType where
  base : BaseType
  nullable : Bool
  deriving DecidableEq, Repr

structure BoundTable where
  name : String
  nullable : Bool
  deriving DecidableEq, Repr

/-- EK8005 admission predicate for `${expr}` interpolation. -/
def holeAdmitted (pos : SqlPosition) (fusedToIdent : Bool) (insideQuotes : Bool) : Bool :=
  (pos == SqlPosition.value) && !fusedToIdent && !insideQuotes

/-- A hole can inject raw SQL syntax iff it is outside value position, fused, or quoted. -/
def canInjectSql (pos : SqlPosition) (fusedToIdent : Bool) (insideQuotes : Bool) : Bool :=
  (pos != SqlPosition.value) || fusedToIdent || insideQuotes

/-- Apply a SQL JOIN to an existing list of bound tables and a new right table. -/
def applyJoin (scope : List BoundTable) (jk : JoinKind) (rightName : String) : List BoundTable :=
  let widenLeft := jk == JoinKind.right || jk == JoinKind.full
  let rightNull := jk == JoinKind.left || jk == JoinKind.full
  let updatedLeft := scope.map (fun bt => { bt with nullable := bt.nullable || widenLeft })
  updatedLeft ++ [{ name := rightName, nullable := rightNull }]

/-- Static type widening for a column belonging to a bound table. -/
def boundColType (bt : BoundTable) (c : ColType) : ColType :=
  { c with nullable := c.nullable || bt.nullable }

/-- COALESCE(a, b) nullability narrowing. -/
def coalesceNullable (aNull bNull : Bool) : Bool :=
  aNull && bNull

/-- Nominal + primitive assignability on base types. -/
def baseAssignable : BaseType -> BaseType -> Bool
  | .string, .string => true
  | .number, .number => true
  | .bool, .bool => true
  | .branded t1 u1, .branded t2 u2 => (t1 == t2) && (u1 == u2)
  | .branded _ u, dst => baseAssignable u dst
  | _, _ => false

/-- Column type assignability (null cannot flow into non-null). -/
def colAssignable (src dst : ColType) : Bool :=
  baseAssignable src.base dst.base && (!src.nullable || dst.nullable)

/-- EK8008 dialect feature gate. -/
def featureAllowed (d : Dialect) (f : SqlFeature) : Bool :=
  match f with
  | .ilike | .pgCast => d == Dialect.postgres
  | .fullJoin | .returning | .onConflict | .nullsOrder => d != Dialect.mysql

/-- Engine capability ground truth. -/
def engineSupports (d : Dialect) (f : SqlFeature) : Bool :=
  match d, f with
  | .postgres, _ => true
  | .sqlite, .ilike => false
  | .sqlite, .pgCast => false
  | .sqlite, _ => true
  | .mysql, _ => false

/-! ### Theorem 1: Parameterization / SQL-Injection Impossibility (EK8005) -/

theorem sql_injection_impossibility
    (pos : SqlPosition) (fused insideQuotes : Bool) :
    holeAdmitted pos fused insideQuotes = true ->
    canInjectSql pos fused insideQuotes = false := by
  cases pos <;> cases fused <;> cases insideQuotes <;> decide

theorem admitted_hole_is_strictly_value
    (pos : SqlPosition) (fused insideQuotes : Bool) :
    holeAdmitted pos fused insideQuotes = true ->
    pos = SqlPosition.value ∧ fused = false ∧ insideQuotes = false := by
  cases pos <;> cases fused <;> cases insideQuotes <;> decide

/-! ### Theorem 2: LEFT / RIGHT / FULL JOIN Nullability Soundness -/

theorem left_join_right_table_nullable (scope : List BoundTable) (r : String) :
    (applyJoin scope JoinKind.left r).getLast? = some { name := r, nullable := true } := by
  simp [applyJoin]

theorem full_join_right_table_nullable (scope : List BoundTable) (r : String) :
    (applyJoin scope JoinKind.full r).getLast? = some { name := r, nullable := true } := by
  simp [applyJoin]

theorem right_join_widens_all_left_tables (scope : List BoundTable) (r : String) :
    ∀ bt ∈ scope, { bt with nullable := true } ∈ applyJoin scope JoinKind.right r := by
  intro bt hmem
  simp only [applyJoin, beq_self_eq_true, Bool.true_or, Bool.or_true, List.mem_append, List.mem_map]
  left
  exact ⟨bt, hmem, rfl⟩

theorem full_join_widens_all_left_tables (scope : List BoundTable) (r : String) :
    ∀ bt ∈ scope, { bt with nullable := true } ∈ applyJoin scope JoinKind.full r := by
  intro bt hmem
  simp only [applyJoin, beq_self_eq_true, Bool.or_true, List.mem_append, List.mem_map]
  left
  exact ⟨bt, hmem, rfl⟩

/-! ### Theorem 3: Join-Chain Nullability Monotonicity -/

theorem join_preserves_existing_nullability
    (scope : List BoundTable) (jk : JoinKind) (r : String) (bt : BoundTable)
    (hmem : bt ∈ scope) (hnull : bt.nullable = true) :
    bt ∈ applyJoin scope jk r := by
  simp only [applyJoin, List.mem_append, List.mem_map]
  left
  refine ⟨bt, hmem, ?_⟩
  cases bt with
  | mk name nullable =>
    simp at hnull
    subst hnull
    simp

/-! ### Theorem 4: Nullable Bound Table Always Widens Column Type -/

theorem nullable_table_widens_column (bt : BoundTable) (c : ColType) :
    bt.nullable = true -> (boundColType bt c).nullable = true := by
  intro h
  simp [boundColType, h]

/-! ### Theorem 5: COALESCE Non-Null Narrowing -/

theorem coalesce_nonnull_iff (aNull bNull : Bool) :
    coalesceNullable aNull bNull = false ↔ (aNull = false ∨ bNull = false) := by
  cases aNull <;> cases bNull <;> decide

/-! ### Theorem 6: Nominal Brand Separation (EK8006 / EK8007) -/

theorem distinct_brands_never_assignable (t1 t2 : String) (u : BaseType) (hne : t1 ≠ t2) :
    baseAssignable (.branded t1 u) (.branded t2 u) = false := by
  simp [baseAssignable, hne]

theorem nullable_value_not_assignable_to_nonnull (b : BaseType) :
    colAssignable { base := b, nullable := true } { base := b, nullable := false } = false := by
  simp [colAssignable]

/-! ### Theorem 7: Dialect Feature Soundness (EK8008) -/

theorem dialect_feature_sound (d : Dialect) (f : SqlFeature) :
    featureAllowed d f = true -> engineSupports d f = true := by
  cases d <;> cases f <;> decide

theorem sqlite_rejects_ilike : featureAllowed Dialect.sqlite SqlFeature.ilike = false := by
  decide

theorem mysql_rejects_returning : featureAllowed Dialect.mysql SqlFeature.returning = false := by
  decide

end Vip80SqlSoundness
