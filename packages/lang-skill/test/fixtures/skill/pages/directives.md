# Directives

```tweet
thought Base "a thought to continue from"
```

```tweet
// continues
tweet FromBase from Base {
  max 200
}
```

```vibe
// lowered
export const FromBase: __tweetfixture.TweetSpec = { name: "FromBase", thought: Base, voice: __tweetfixture.DEFAULT_VOICE, format: "single", max: 200, variants: 6, rubric: __tweetfixture.DEFAULT_RUBRIC, model: __tweetfixture.DEFAULT_MODEL, search: [] }
```

```vibe
// lowered
export const FromBase = "this is not what it lowers to"
```

```tweet
// expect-error: LK0102
voice Bob {
  about "Ships on Fridays."
  never hashtags
}
```

```tweet
// expect-error: TW2101
thought Clean "this block has no error at all"
```

```tweet
// fragment
voice {
```

```tweet
tweet Orphan from Missing {
  max 100
}
```
