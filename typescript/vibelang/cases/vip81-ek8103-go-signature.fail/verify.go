package main

// #include <stdint.h>
import "C"

//export verify_go
func verify_go(a C.int32_t, b C.int32_t) C.int32_t {
	return a + b
}

func main() {}
