package vibelangfuzz

// p0Bytes reads generator choices from a fuzz input. A read past the end
// returns 0, so every input, including the empty one, names one program.
type p0Bytes struct {
	data []byte
	at   int
}

// pick returns a choice in [0, n).
func (b *p0Bytes) pick(n int) int {
	if n <= 1 || b.at >= len(b.data) {
		b.at++
		return 0
	}
	v := int(b.data[b.at]) % n
	b.at++
	return v
}

// flag returns a boolean choice.
func (b *p0Bytes) flag() bool { return b.pick(2) == 1 }

// p0Seeds adds one seed per value of the leading byte in [0, kinds), each with
// the given tails, so the short seed run reaches every generated shape.
func p0Seeds(add func(...any), kinds int, tails ...[]byte) {
	add([]byte{})
	for kind := range kinds {
		for _, tail := range tails {
			add(append([]byte{byte(kind)}, tail...))
		}
	}
}
