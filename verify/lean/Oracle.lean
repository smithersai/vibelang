import Hygiene

def main (args : List String) : IO Unit := do
  for bits in args do
    if !(bits.toList.all fun c => c == '0' || c == '1') then
      throw (IO.userError "expected a binary reservation vector")
    IO.println (Hygiene.firstFree (bits.toList.map (· == '1')))
