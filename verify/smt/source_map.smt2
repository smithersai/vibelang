; originalPosition after sort.Search selects the first segment ending after p.
; left is the original end of the preceding segment (zero at the front).
(set-logic QF_LIA)
(declare-const left Int)
(declare-const orig Int)
(declare-const start Int)
(declare-const end Int)
(declare-const p Int)
(declare-const q Int)
(assert (and (<= 0 left) (<= left orig) (<= 0 start) (< start end)))
(define-fun lookup ((x Int)) Int
  (ite (< x start) left (ite (< x end) (+ orig (- x start)) (+ orig (- end start)))))
(assert (and (<= 0 p) (<= p q)))
(check-sat)
(push)
(assert (> (lookup p) (lookup q)))
(check-sat)
(pop)
(push)
; Each byte of a verbatim segment round-trips, including its first byte.
(assert (and (<= start p) (< p end) (not (= (+ start (- (lookup p) orig)) p))))
(check-sat)
(pop)
