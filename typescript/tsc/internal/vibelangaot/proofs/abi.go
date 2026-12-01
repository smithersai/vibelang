package proofs

// Frozen ABI constants the proofs depend on. They restate values from
// vibelangaot/contracts.go and spec/runtime-abi.d.ts so this package needs no
// import from vibelangaot. TestABIConstantsMatchContracts reads contracts.go
// and fails when a value drifts.
const (
	// MaxSyncDepth mirrors MaxSyncRecursionDepth / $MAX_SYNC_DEPTH (Theorem 4).
	MaxSyncDepth = 256
	// SABWordGeneration mirrors the batch generation header word.
	SABWordGeneration = 0
	// SABWordNextTask mirrors the atomic work cursor header word.
	SABWordNextTask = 1
	// SABWordCancelFlag mirrors the structured cancellation header word.
	SABWordCancelFlag = 3
	// SABHeaderBytes mirrors the size of the control header in bytes.
	SABHeaderBytes = 64
)
