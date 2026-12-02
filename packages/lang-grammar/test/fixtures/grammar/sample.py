"""Constrained random generation from the llguidance token mask of one Lark grammar (feature 11, soundness).

Input on stdin: {"grammar", "n", "seed", "words": [...]}. Walks the byte tokenizer's mask from the start of the
grammar, choosing an allowed byte at random (structural bytes weighted up) or, now and then, a whole word from
`words` when the mask allows all of it, and stops at end of sequence. Prints {"llguidanceVersion", "sources"}: the
programs llguidance finished, which the kit must accept for the grammar to be sound for constrained decoding.
Exit 3 when llguidance is missing, 1 when it refuses the grammar.
"""
import importlib.metadata
import json
import random
import sys

try:
    import llguidance
except ImportError as error:
    sys.stderr.write("sample: %s; run scripts/grammar-venv.sh first\n" % error)
    sys.exit(3)

job = json.load(sys.stdin)
tok = llguidance.LLTokenizer("byte")
grammar = llguidance.LLMatcher.grammar_from_lark(job["grammar"])
problem = llguidance.LLMatcher.validate_grammar(grammar, tok)
if problem:
    sys.stderr.write("sample: llguidance refused the grammar: %s\n" % problem)
    sys.exit(1)
rnd = random.Random(job["seed"])
ids = {b: tok.tokenize_bytes(bytes([b]))[0] for b in range(256)}
byte_of = {t: b for b, t in ids.items()}
words = [[ids[b] for b in w.encode("utf-8")] for w in job.get("words", [])]


def weight(b):
    c = chr(b)
    if c in ' \n"{},;()': return 6.0
    if c in '/*`$+-=<>!': return 1.0
    if c.isalnum(): return 1.0
    return 0.3 if 32 <= b < 127 else 0.01


sources = []
for _ in range(job["n"]):
    m = llguidance.LLMatcher(tok, grammar, log_level=0)
    data = bytearray()
    for _ in range(1500):
        if words and rnd.random() < 0.15:
            w = rnd.choice(words)
            if m.validate_tokens(w) == len(w):
                m.consume_tokens(w)
                data.extend(byte_of[t] for t in w)
                continue
        mask = m.compute_bitmask()
        allowed = [i * 8 + j for i, byte in enumerate(mask) if byte for j in range(8) if byte >> j & 1]
        if tok.eos_token in allowed and len(data) > 20 and rnd.random() < 0.25:
            m.consume_token(tok.eos_token)
            break
        choices = [t for t in allowed if t in byte_of]
        if not choices:
            break
        t = rnd.choices(choices, weights=[weight(byte_of[t]) for t in choices])[0]
        m.consume_token(t)
        data.append(byte_of[t])
    if m.is_stopped() and m.is_accepting():
        sources.append(bytes(data).decode("utf-8", "replace"))
json.dump({"llguidanceVersion": importlib.metadata.version("llguidance"), "sources": sources}, sys.stdout)
