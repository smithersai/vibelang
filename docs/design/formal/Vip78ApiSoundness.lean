/-
  VIP-78 Formal Verification in Lean 4:
  First-Class `api` Declarations (`export api NotesApi { ... }`)

  Machine-checked with zero `sorry`s (`lean docs/design/formal/Vip78ApiSoundness.lean`).
  Complements the SMT-LIB2 Z3 proof in `docs/design/formal/vip78-api-soundness.smt2`.
-/

namespace Vip78ApiSoundness

inductive HttpMethod where
  | GET | POST | PUT | PATCH | DELETE | HEAD | OPTIONS
  deriving DecidableEq, Repr

def methodForbidsBody : HttpMethod -> Bool
  | .GET  => true
  | .HEAD => true
  | _     => false

/-- EK7804: `body:` is forbidden on `GET` and `HEAD` endpoints. -/
def ek7804Ok (m : HttpMethod) (hasBody : Bool) : Bool :=
  !(methodForbidsBody m && hasBody)

def loweredHasPayload (m : HttpMethod) (hasBody : Bool) : Bool :=
  hasBody && !methodForbidsBody m

/-- Route template segments after leading `/`. -/
inductive RouteSegment where
  | lit (s : String)
  | param (name : String)
  deriving DecidableEq, Repr

/-- Normalized route segment: erases `:param` identifier name to `:*`. -/
inductive NormSegment where
  | lit (s : String)
  | paramWild
  deriving DecidableEq, Repr

def normalizeSegment : RouteSegment -> NormSegment
  | .lit s   => .lit s
  | .param _ => .paramWild

def normalizeRoute (segs : List RouteSegment) : List NormSegment :=
  segs.map normalizeSegment

/-- Renaming any `:param` placeholder in a route template. -/
def renameParams (f : String -> String) (segs : List RouteSegment) : List RouteSegment :=
  segs.map fun
    | .lit s   => .lit s
    | .param p => .param (f p)

/-- EK7802: Path-parameter bijection modeled over finite 8-bit parameter masks. -/
abbrev ParamMask := UInt8

def ek7802Ok (routeMask explicitMask optionalMask : ParamMask) (hasExplicit : Bool) : Bool :=
  if hasExplicit then
    decide (explicitMask = routeMask) && decide (optionalMask = 0)
  else
    true

def loweredParamMask (routeMask explicitMask : ParamMask) (hasExplicit : Bool) : ParamMask :=
  if hasExplicit then explicitMask else routeMask

/-- EK7805: Success status codes lie in `100..599`; error status codes lie in `400..599`. -/
def ek7805SuccessOk (hasStatus : Bool) (status : Nat) : Bool :=
  if hasStatus then decide (100 ≤ status ∧ status ≤ 599) else true

def loweredSuccessStatus (isVoid hasStatus : Bool) (status : Nat) : Nat :=
  if hasStatus then status else if isVoid then 204 else 200

def ek7805ErrorOk (hasStatus : Bool) (status : Nat) : Bool :=
  if hasStatus then decide (400 ≤ status ∧ status ≤ 599) else true

def loweredErrorStatus (hasStatus : Bool) (status : Nat) : Nat :=
  if hasStatus then status else 500

/-- An endpoint record for uniqueness checking (EK7803). -/
structure EndpointSig where
  name   : String
  method : HttpMethod
  route  : List RouteSegment
  deriving DecidableEq, Repr

/-- EK7803: Two distinct endpoints in a group collide iff they share a name or `(method, normalizeRoute)`. -/
def endpointsDistinct (e1 e2 : EndpointSig) : Prop :=
  e1.name ≠ e2.name ∧ ¬(e1.method = e2.method ∧ normalizeRoute e1.route = normalizeRoute e2.route)

/-- Theorem 1: Path-parameter bijection under `EK7802`. -/
theorem path_param_bijection
    (routeMask explicitMask optionalMask : ParamMask) (hasExplicit : Bool)
    (h : ek7802Ok routeMask explicitMask optionalMask hasExplicit = true) :
    loweredParamMask routeMask explicitMask hasExplicit = routeMask := by
  cases hasExplicit with
  | false => rfl
  | true =>
    simp [ek7802Ok, loweredParamMask, Bool.and_eq_true] at h ⊢
    exact h.1

/-- Theorem 2: Explicit path parameters are never optional under `EK7802`. -/
theorem no_optional_path_params
    (routeMask explicitMask optionalMask : ParamMask)
    (h : ek7802Ok routeMask explicitMask optionalMask true = true) :
    optionalMask = 0 := by
  simp [ek7802Ok, Bool.and_eq_true] at h
  exact h.2

/-- Theorem 3: Auto-synthesized `params` when `(path: ...)` is omitted exactly equals `routeMask`. -/
theorem auto_synth_exact (routeMask explicitMask : ParamMask) :
    loweredParamMask routeMask explicitMask false = routeMask := rfl

/-- Theorem 4: Method-body safety (`GET` and `HEAD` never lower with a request payload). -/
theorem get_head_never_have_body
    (m : HttpMethod) (hasBody : Bool)
    (h : ek7804Ok m hasBody = true)
    (hm : m = .GET ∨ m = .HEAD) :
    loweredHasPayload m hasBody = false := by
  rcases hm with rfl | rfl <;> cases hasBody <;> simp [ek7804Ok, loweredHasPayload, methodForbidsBody] at h ⊢

/-- Theorem 5: Parameter renaming is invariant under route normalization (`EK7803`). -/
theorem route_rename_normalizes_equal (f : String -> String) (segs : List RouteSegment) :
    normalizeRoute (renameParams f segs) = normalizeRoute segs := by
  induction segs with
  | nil => rfl
  | cons seg rest ih =>
    cases seg with
    | lit s =>
      simp [normalizeRoute, renameParams, normalizeSegment] at ih ⊢
      exact ih
    | param p =>
      simp [normalizeRoute, renameParams, normalizeSegment] at ih ⊢
      exact ih

/-- Theorem 6: Renamed-param duplicate routes are always caught by `EK7803`. -/
theorem renamed_route_collision_rejected
    (n1 n2 : String) (m : HttpMethod) (f : String -> String) (segs : List RouteSegment) :
    ¬ endpointsDistinct ⟨n1, m, segs⟩ ⟨n2, m, renameParams f segs⟩ := by
  intro ⟨_, hroute⟩
  apply hroute
  exact ⟨rfl, (route_rename_normalizes_equal f segs).symm⟩

/-- Theorem 7: Accepted success status code always lies in HTTP range `[100, 599]`. -/
theorem success_status_in_range
    (isVoid hasStatus : Bool) (status : Nat)
    (h : ek7805SuccessOk hasStatus status = true) :
    100 ≤ loweredSuccessStatus isVoid hasStatus status ∧
    loweredSuccessStatus isVoid hasStatus status ≤ 599 := by
  cases hasStatus with
  | true =>
    simp [ek7805SuccessOk, loweredSuccessStatus] at h ⊢
    exact h
  | false =>
    cases isVoid <;> simp [loweredSuccessStatus]

/-- Theorem 8: Accepted error status code always lies in HTTP error range `[400, 599]`. -/
theorem error_status_in_range
    (hasStatus : Bool) (status : Nat)
    (h : ek7805ErrorOk hasStatus status = true) :
    400 ≤ loweredErrorStatus hasStatus status ∧
    loweredErrorStatus hasStatus status ≤ 599 := by
  cases hasStatus with
  | true =>
    simp [ek7805ErrorOk, loweredErrorStatus] at h ⊢
    exact h
  | false =>
    simp [loweredErrorStatus]

/-- Theorem 9: Accepted error status code is never in `2xx`/`3xx`. -/
theorem error_status_never_success_range
    (hasStatus : Bool) (status : Nat)
    (h : ek7805ErrorOk hasStatus status = true) :
    ¬(200 ≤ loweredErrorStatus hasStatus status ∧ loweredErrorStatus hasStatus status < 400) := by
  have ⟨hlo, _⟩ := error_status_in_range hasStatus status h
  omega

/-- Theorem 10: End-to-end VIP-78 endpoint soundness theorem. -/
theorem vip78_endpoint_soundness
    (m : HttpMethod) (hasBody isVoid hasSuccSt hasErrSt hasExplicit : Bool)
    (succSt errSt : Nat) (routeMask explicitMask optionalMask : ParamMask)
    (hParams : ek7802Ok routeMask explicitMask optionalMask hasExplicit = true)
    (hBody   : ek7804Ok m hasBody = true)
    (hSucc   : ek7805SuccessOk hasSuccSt succSt = true)
    (hErr    : ek7805ErrorOk hasErrSt errSt = true) :
    loweredParamMask routeMask explicitMask hasExplicit = routeMask ∧
    ((m = .GET ∨ m = .HEAD) -> loweredHasPayload m hasBody = false) ∧
    (100 ≤ loweredSuccessStatus isVoid hasSuccSt succSt ∧ loweredSuccessStatus isVoid hasSuccSt succSt ≤ 599) ∧
    (400 ≤ loweredErrorStatus hasErrSt errSt ∧ loweredErrorStatus hasErrSt errSt ≤ 599) := by
  refine ⟨
    path_param_bijection routeMask explicitMask optionalMask hasExplicit hParams,
    fun hm => get_head_never_have_body m hasBody hBody hm,
    success_status_in_range isVoid hasSuccSt succSt hSucc,
    error_status_in_range hasErrSt errSt hErr
  ⟩

end Vip78ApiSoundness
