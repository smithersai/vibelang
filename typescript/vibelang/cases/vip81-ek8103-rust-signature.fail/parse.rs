#[unsafe(no_mangle)]
pub extern "C" fn parse_len(ptr: *const u8, len: u64) -> u64 {
    let _ = ptr;
    len
}
