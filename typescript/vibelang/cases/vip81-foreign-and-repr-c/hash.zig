export fn fast_hash(ptr: [*]const u8, len: u64) callconv(.c) u64 {
    _ = ptr;
    return len;
}
