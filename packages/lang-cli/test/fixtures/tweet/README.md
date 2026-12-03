# tweet-fixture

The shared test language of the VibeLang language kit. It is fucorytweetlang's surface, renamed `tweet-fixture` and cut down to what the kit's tests need: the definition in [language.lang](language.lang), a small runtime in [src/](src/index.vibe), examples, seeded-defect cases and a corpus.

A `.tweet` file is a VibeLang module plus six declaration forms: `voice`, `thought`, `rubric`, `tweet`, `thread` and `schedule`. The kit lowers them to typed VibeLang constants, line for line, so compiler diagnostics and stack frames point at the `.tweet` lines.

```tweet
voice Will {
  handle "@fucory"
  about "Builds compilers and developer tools. Posts about what he shipped, measured or broke this week."
  sounds like "a senior engineer talking to peers, lowercase, dry, specific"
  never "hashtags", "emoji", "engagement bait"
  example "spent 3 weeks making the compiler 40% faster. 38 of those points came from deleting one cache."
}

thought Parking {
  "parking lots are the only place where everyone agrees that the lines are the law"
}

tweet ParkingLines from Parking {
  voice Will
  max 240
  variants 6
}

schedule Tuesday {
  post ParkingLines
  at "2026-12-02 09:00 America/Los_Angeles"
}
```

```sh
vibe-lang check examples/shower-thought.tweet    # lower, type-check and evaluate the rules
vibe-lang run examples/shower-thought.tweet      # run it against the fixture runtime; nothing is posted
```

## What the fixture covers

- **Record forms.** Keys with aliases (`example` / `examples`), lists, repeatable fields, an inline header string (`thought J "text"`), `from` references, keyword defaults (`tweet` vs `thread`), `when` defaults and `{ const }` defaults from the runtime.
- **A pattern field.** `rubric` gates are `<dimension> >= n` or `<dimension> <= n`.
- **Ontology.** One invariant (`TW2101`) and an action, `publish`, whose three rules (`TW2201` to `TW2203`) are checked at compile time where they can be decided.
- **Run time.** `src/index.vibe` exports `runProgram` and `failHere`; `cases/boom.tweet` throws from a host line so the tests can check that the stack frame names the `.tweet` file.

[SKILL.md](SKILL.md) teaches the forms and the rules to an agent.

## License

Adapted from fucorytweetlang (MIT). Part of the VibeLang repository's tests.
