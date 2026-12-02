# chatops

`chatops` declares the providers, threads and turns of a chat client. A `.chat` file is a VibeLang module whose declarations the kit lowers, line for line, to typed constants.

```chatops
provider Scripted {
  model "scripted-echo"
}

thread Billing {
  title "Billing help"
  via Scripted
}
```

A turn is sent to its provider only when its role is `user` (rule `CH2101`).

```sh
npm run build
npm run test
```
