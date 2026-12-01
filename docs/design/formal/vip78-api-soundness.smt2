; VIP-78 Formal Verification in SMT-LIB2 (Z3):
; First-Class `api` Declarations (`export api NotesApi { ... }`)
;
; Proves 8 soundness theorems (all 8 must return `unsat`):
;   1. Path-param bijection (no missing route params in lowered schema)
;   2. Path-param bijection (no phantom keys in lowered schema)
;   3. Auto-synthesis exactness when `(path: ...)` is omitted
;   4. Method-body safety (`GET` and `HEAD` never lower with a request payload)
;   5. Route uniqueness & parameter-renaming collision-freedom (`EK7803`)
;   6. Success HTTP status code range soundness (`100..599`, `EK7805`)
;   7. Error HTTP status code range soundness (`400..599`, `EK7805`)
;   8. Non-ambient & schema-validity preservation (`EK7806`, `EK7807`)

(set-logic ALL)

(declare-datatypes ((HttpMethod 0)) (
  ((GET) (POST) (PUT) (PATCH) (DELETE) (HEAD) (OPTIONS))
))

(define-fun method_forbids_body ((m HttpMethod)) Bool
  (or (= m GET) (= m HEAD)))

(define-fun ek7804_ok ((m HttpMethod) (has_body Bool)) Bool
  (not (and (method_forbids_body m) has_body)))

(define-fun lowered_has_payload ((m HttpMethod) (has_body Bool)) Bool
  (and has_body (not (method_forbids_body m))))

; Path-parameter sets modeled as 8-bit bitmasks over route parameter slots.
(define-fun ek7802_ok ((route_mask (_ BitVec 8)) (explicit_mask (_ BitVec 8)) (opt_mask (_ BitVec 8)) (has_explicit Bool)) Bool
  (ite has_explicit
    (and (= explicit_mask route_mask) (= opt_mask #x00))
    true))

(define-fun lowered_param_mask ((route_mask (_ BitVec 8)) (explicit_mask (_ BitVec 8)) (has_explicit Bool)) (_ BitVec 8)
  (ite has_explicit explicit_mask route_mask))

; Status-code validation (EK7805).
(define-fun ek7805_success_ok ((has_status Bool) (status Int)) Bool
  (ite has_status (and (<= 100 status) (<= status 599)) true))

(define-fun lowered_success_status ((is_void Bool) (has_status Bool) (status Int)) Int
  (ite has_status status (ite is_void 204 200)))

(define-fun ek7805_error_ok ((has_status Bool) (status Int)) Bool
  (ite has_status (and (<= 400 status) (<= status 599)) true))

(define-fun lowered_error_status ((has_status Bool) (status Int)) Int
  (ite has_status status 500))

; Route normalization erases param names, keeping (static_skeleton, param_arity).
(declare-datatypes ((RouteTemplate 0)) (
  ((route_tmpl (skeleton Int) (param_name_hash Int)))
))

(define-fun normalize_route ((r RouteTemplate)) Int
  (skeleton r))

(define-fun ek7803_pair_ok
    ((name1 Int) (m1 HttpMethod) (r1 RouteTemplate)
     (name2 Int) (m2 HttpMethod) (r2 RouteTemplate)) Bool
  (and (not (= name1 name2))
       (not (and (= m1 m2) (= (normalize_route r1) (normalize_route r2))))))

; ============================================================================
; Theorem 1: Path-Param Bijection — No missing route params in lowered schema
; ============================================================================
(push)
(declare-const rmask (_ BitVec 8))
(declare-const emask (_ BitVec 8))
(declare-const omask (_ BitVec 8))
(declare-const has_exp Bool)
(assert (ek7802_ok rmask emask omask has_exp))
(assert (not (= (bvand rmask (bvnot (lowered_param_mask rmask emask has_exp))) #x00)))
(check-sat)
(pop)

; ============================================================================
; Theorem 2: Path-Param Bijection — No phantom keys in lowered schema
; ============================================================================
(push)
(declare-const rmask (_ BitVec 8))
(declare-const emask (_ BitVec 8))
(declare-const omask (_ BitVec 8))
(declare-const has_exp Bool)
(assert (ek7802_ok rmask emask omask has_exp))
(assert (not (= (bvand (lowered_param_mask rmask emask has_exp) (bvnot rmask)) #x00)))
(check-sat)
(pop)

; ============================================================================
; Theorem 3: Auto-synthesis exactness when `(path: ...)` is omitted
; ============================================================================
(push)
(declare-const rmask (_ BitVec 8))
(declare-const emask (_ BitVec 8))
(assert (not (= (lowered_param_mask rmask emask false) rmask)))
(check-sat)
(pop)

; ============================================================================
; Theorem 4: Method-Body Safety (`GET`/`HEAD` never have a lowered payload)
; ============================================================================
(push)
(declare-const m HttpMethod)
(declare-const has_body Bool)
(assert (ek7804_ok m has_body))
(assert (or (= m GET) (= m HEAD)))
(assert (lowered_has_payload m has_body))
(check-sat)
(pop)

; ============================================================================
; Theorem 5: Route uniqueness & parameter-renaming collision-freedom (`EK7803`)
; Even if two routes use different `:param` names (`param_name_hash` differs),
; sharing `(method, skeleton)` is always rejected by `EK7803`.
; ============================================================================
(push)
(declare-const n1 Int)
(declare-const n2 Int)
(declare-const m1 HttpMethod)
(declare-const m2 HttpMethod)
(declare-const sk1 Int)
(declare-const sk2 Int)
(declare-const p1 Int)
(declare-const p2 Int)
(assert (ek7803_pair_ok n1 m1 (route_tmpl sk1 p1) n2 m2 (route_tmpl sk2 p2)))
(assert (or (= n1 n2) (and (= m1 m2) (= sk1 sk2))))
(check-sat)
(pop)

; ============================================================================
; Theorem 6: Success status code is always in [100, 599]
; ============================================================================
(push)
(declare-const is_void Bool)
(declare-const has_st Bool)
(declare-const st Int)
(assert (ek7805_success_ok has_st st))
(assert (let ((s (lowered_success_status is_void has_st st)))
          (or (< s 100) (> s 599))))
(check-sat)
(pop)

; ============================================================================
; Theorem 7: Error status code is always in [400, 599] (never 1xx/2xx/3xx)
; ============================================================================
(push)
(declare-const has_st Bool)
(declare-const st Int)
(assert (ek7805_error_ok has_st st))
(assert (let ((e (lowered_error_status has_st st)))
          (or (< e 400) (> e 599))))
(check-sat)
(pop)

; ============================================================================
; Theorem 8: Non-ambient & schema-validity preservation (`EK7806`, `EK7807`)
; ============================================================================
(push)
(declare-const is_ambient Bool)
(declare-const all_schemas_valid Bool)
(define-fun ek7806_ok () Bool all_schemas_valid)
(define-fun ek7807_ok () Bool (not is_ambient))
(assert ek7806_ok)
(assert ek7807_ok)
(assert (or is_ambient (not all_schemas_valid)))
(check-sat)
(pop)
