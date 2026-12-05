/-
  VIP-81 Formal Verification in Lean 4:
  Built-In Zero-Dependency Multi-Language Native FFI (Vibe ABI v1)

  Machine-checked with zero `sorry`s (`lean docs/design/formal/Vip81FfiAbiSoundness.lean`).
  Complements the SMT-LIB2 Z3 proof in `docs/design/formal/vip81-ffi-abi-soundness.smt2`.
-/

namespace Vip81FfiAbiSoundness

/-- C11 alignment rounding up `offset` to the next multiple of `align`. -/
def alignUp (offset align : Nat) : Nat :=
  if align == 0 then offset
  else
    let rem := offset % align
    if rem == 0 then offset else offset + (align - rem)

theorem alignUp_ge (offset align : Nat) : offset ≤ alignUp offset align := by
  unfold alignUp
  split
  · exact Nat.le_refl offset
  · dsimp only
    split
    · exact Nat.le_refl offset
    · exact Nat.le_add_right offset _

theorem alignUp_dvd (offset align : Nat) (h : align > 0) :
    align ∣ alignUp offset align := by
  unfold alignUp
  have hne : (align == 0) = false := by
    cases align with
    | zero => contradiction
    | succ _ => rfl
  simp only [hne, Bool.false_eq_true, ↓reduceIte]
  by_cases hrem : offset % align = 0
  · simp [hrem]
    exact Nat.dvd_of_mod_eq_zero hrem
  · have hbeq : (offset % align == 0) = false := beq_false_of_ne hrem
    simp only [hbeq, Bool.false_eq_true, ↓reduceIte]
    have hlt : offset % align < align := Nat.mod_lt offset h
    have hdiv : offset = align * (offset / align) + offset % align := (Nat.div_add_mod offset align).symm
    refine ⟨offset / align + 1, ?_⟩
    rw [Nat.mul_add, Nat.mul_one]
    omega

theorem alignUp_lt (offset align : Nat) (h : align > 0) :
    alignUp offset align < offset + align := by
  unfold alignUp
  have hne : (align == 0) = false := by
    cases align with
    | zero => contradiction
    | succ _ => rfl
  simp only [hne, Bool.false_eq_true, ↓reduceIte]
  by_cases hrem : offset % align = 0
  · simp [hrem]
    omega
  · have hbeq : (offset % align == 0) = false := beq_false_of_ne hrem
    simp only [hbeq, Bool.false_eq_true, ↓reduceIte]
    have hpos : offset % align > 0 := Nat.pos_of_ne_zero hrem
    have hlt : offset % align < align := Nat.mod_lt offset h
    omega

/-- A field descriptor with positive byte size and positive alignment. -/
structure FieldDesc where
  size : Nat
  align : Nat
  size_pos : size > 0
  align_pos : align > 0

/-- A laid-out field with its computed byte offset. -/
structure LaidOutField where
  offset : Nat
  size : Nat
  align : Nat

/-- Step-by-step C11 struct layout accumulator. -/
def layoutStep (cursor maxAlign : Nat) : List FieldDesc → List LaidOutField × Nat × Nat
  | [] => ([], cursor, maxAlign)
  | f :: rest =>
    let off := alignUp cursor f.align
    let nextCursor := off + f.size
    let nextMax := max maxAlign f.align
    let (tail, endCursor, finalMax) := layoutStep nextCursor nextMax rest
    ({ offset := off, size := f.size, align := f.align } :: tail, endCursor, finalMax)

/-- Full C11 struct layout computation (fields, totalSize, structAlign). -/
def computeLayout (fields : List FieldDesc) : List LaidOutField × Nat × Nat :=
  let (laidOut, endCursor, maxAlign) := layoutStep 0 1 fields
  let totalSize := if fields.isEmpty then 0 else alignUp endCursor maxAlign
  (laidOut, totalSize, maxAlign)

theorem layoutStep_maxAlign_ge (cursor maxAlign : Nat) (fs : List FieldDesc) :
    maxAlign ≤ (layoutStep cursor maxAlign fs).2.2 := by
  induction fs generalizing cursor maxAlign with
  | nil =>
    simp [layoutStep]
  | cons f rest ih =>
    simp only [layoutStep]
    have h1 : maxAlign ≤ max maxAlign f.align := Nat.le_max_left maxAlign f.align
    have h2 : max maxAlign f.align ≤ (layoutStep (alignUp cursor f.align + f.size) (max maxAlign f.align) rest).2.2 :=
      ih (alignUp cursor f.align + f.size) (max maxAlign f.align)
    exact Nat.le_trans h1 h2

theorem layoutStep_cursor_le (cursor maxAlign : Nat) (fs : List FieldDesc) :
    cursor ≤ (layoutStep cursor maxAlign fs).2.1 := by
  induction fs generalizing cursor maxAlign with
  | nil =>
    simp [layoutStep]
  | cons f rest ih =>
    simp only [layoutStep]
    have h1 : cursor ≤ alignUp cursor f.align := alignUp_ge cursor f.align
    have h2 : alignUp cursor f.align ≤ alignUp cursor f.align + f.size := Nat.le_add_right _ _
    have h3 := ih (alignUp cursor f.align + f.size) (max maxAlign f.align)
    exact Nat.le_trans (Nat.le_trans h1 h2) h3

theorem layoutStep_fields_aligned_and_bounded (cursor maxAlign : Nat) (fs : List FieldDesc) :
    ∀ lf ∈ (layoutStep cursor maxAlign fs).1,
      cursor ≤ lf.offset ∧
      lf.align ∣ lf.offset ∧
      lf.offset + lf.size ≤ (layoutStep cursor maxAlign fs).2.1 := by
  induction fs generalizing cursor maxAlign with
  | nil =>
    intro lf hmem
    simp [layoutStep] at hmem
  | cons f rest ih =>
    intro lf hmem
    simp only [layoutStep, List.mem_cons] at hmem
    cases hmem with
    | inl heq =>
      subst heq
      refine ⟨alignUp_ge cursor f.align, alignUp_dvd cursor f.align f.align_pos, ?_⟩
      exact layoutStep_cursor_le (alignUp cursor f.align + f.size) (max maxAlign f.align) rest
    | inr htail =>
      have hrec := ih (alignUp cursor f.align + f.size) (max maxAlign f.align) lf htail
      refine ⟨?_, hrec.2.1, hrec.2.2⟩
      have h1 := alignUp_ge cursor f.align
      have h2 : alignUp cursor f.align ≤ alignUp cursor f.align + f.size := Nat.le_add_right _ _
      exact Nat.le_trans (Nat.le_trans h1 h2) hrec.1

/-- Theorem: Every laid-out field of ANY @repr("C") struct is aligned and within totalSize. -/
theorem computeLayout_fields_sound (fields : List FieldDesc) :
    let res := computeLayout fields
    ∀ lf ∈ res.1, lf.align ∣ lf.offset ∧ lf.offset + lf.size ≤ res.2.1 := by
  intro res lf hmem
  cases fields with
  | nil =>
    simp [res, computeLayout, layoutStep] at hmem
  | cons f rest =>
    have h := layoutStep_fields_aligned_and_bounded 0 1 (f :: rest) lf hmem
    have hpad := alignUp_ge (layoutStep 0 1 (f :: rest)).2.1 (layoutStep 0 1 (f :: rest)).2.2
    refine ⟨h.2.1, Nat.le_trans h.2.2 ?_⟩
    simpa [res, computeLayout] using hpad

/-- Theorem: Total size of ANY @repr("C") struct is a multiple of its alignment (`size % align == 0`). -/
theorem computeLayout_totalSize_aligned (fields : List FieldDesc) :
    let res := computeLayout fields
    res.2.2 ∣ res.2.1 := by
  cases fields with
  | nil =>
    exact Nat.dvd_zero 1
  | cons f rest =>
    have hpos : (layoutStep 0 1 (f :: rest)).2.2 > 0 := by
      have hge := layoutStep_maxAlign_ge 0 1 (f :: rest)
      omega
    simpa [computeLayout] using alignUp_dvd (layoutStep 0 1 (f :: rest)).2.1 (layoutStep 0 1 (f :: rest)).2.2 hpos

/-- Theorem: Adjacent fields in ANY @repr("C") struct never overlap (`prev.offset + prev.size ≤ next.offset`). -/
theorem layoutStep_pairwise_non_overlap (cursor maxAlign : Nat) (fs : List FieldDesc) :
    (layoutStep cursor maxAlign fs).1.Pairwise (fun a b => a.offset + a.size ≤ b.offset) := by
  induction fs generalizing cursor maxAlign with
  | nil =>
    simp [layoutStep]
  | cons f rest ih =>
    simp only [layoutStep]
    rw [List.pairwise_cons]
    refine ⟨?_, ih (alignUp cursor f.align + f.size) (max maxAlign f.align)⟩
    intro b hb
    exact (layoutStep_fields_aligned_and_bounded (alignUp cursor f.align + f.size) (max maxAlign f.align) rest b hb).1

/-- Theorem: Nested @repr("C") struct preserves alignment of every inner sub-field. -/
theorem nested_field_aligned (outerOff relOff innerAlign subAlign : Nat)
    (hSubDivInner : subAlign ∣ innerAlign)
    (hOuterAligned : innerAlign ∣ outerOff)
    (hRelAligned : subAlign ∣ relOff) :
    subAlign ∣ (outerOff + relOff) := by
  exact Nat.dvd_add (Nat.dvd_trans hSubDivInner hOuterAligned) hRelAligned

/-- Mutability discipline for `slice<T>` / `mut slice<T>` and `ptr<T>` / `mut ptr<T>` (EK8105). -/
inductive Mutability where
  | constBuf
  | mutBuf
  deriving DecidableEq, Repr

def allowsPass (arg : Mutability) (requiresMut : Bool) : Bool :=
  if requiresMut then arg == .mutBuf else true

/-- Theorem: An immutable buffer can NEVER pass to a `mut slice<T>` or `mut ptr<T>` parameter (EK8105). -/
theorem const_never_coerced_to_mut : allowsPass .constBuf true = false := rfl

/-- VIP-58 / VIP-81 Capability.Ffi policy model. -/
structure CapPolicy where
  allow : String → Bool
  deny : String → Bool

def CapPolicy.permits (p : CapPolicy) (path : String) : Bool :=
  p.allow path && !p.deny path

def CapPolicy.attenuates (inner outer : CapPolicy) : Prop :=
  (∀ path, inner.allow path = true → outer.allow path = true) ∧
  (∀ path, outer.deny path = true → inner.deny path = true)

/-- Theorem: A deny rule is an absolute veto (EK5801). -/
theorem capability_deny_veto (p : CapPolicy) (path : String) (hd : p.deny path = true) :
    p.permits path = false := by
  simp [CapPolicy.permits, hd]

/-- Theorem: Policy attenuation is monotonic — narrowing a policy never grants a previously denied path. -/
theorem capability_attenuation_monotone (inner outer : CapPolicy) (path : String)
    (hAtt : inner.attenuates outer)
    (hPerm : inner.permits path = true) :
    outer.permits path = true := by
  simp only [CapPolicy.permits, Bool.and_eq_true, Bool.not_eq_true'] at hPerm ⊢
  refine ⟨hAtt.1 path hPerm.1, ?_⟩
  cases hOuterDeny : outer.deny path with
  | false => rfl
  | true =>
    have hInnerDeny := hAtt.2 path hOuterDeny
    rw [hInnerDeny] at hPerm
    exact False.elim (Bool.noConfusion hPerm.2)

/-- Scope lifecycle state machine for Library and Callback handles. -/
structure ScopeHandleState where
  scopeClosed : Bool
  handleClosed : Bool
  invariant : scopeClosed = true → handleClosed = true

def canDispatchCall (s : ScopeHandleState) : Bool := !s.handleClosed

/-- Theorem: After Scope exit, no native FFI call or callback can dispatch (zero use-after-close). -/
theorem scope_exit_prevents_use_after_close (s : ScopeHandleState) (hClosed : s.scopeClosed = true) :
    canDispatchCall s = false := by
  have hHandle := s.invariant hClosed
  simp [canDispatchCall, hHandle]

end Vip81FfiAbiSoundness
