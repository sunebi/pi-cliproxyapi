# pi-cliproxyapi

[![npm](https://img.shields.io/npm/v/@sunebi/pi-cliproxyapi?style=flat-square&colorA=121212&colorB=4d9375)](https://www.npmjs.com/package/@sunebi/pi-cliproxyapi) [![stars](https://img.shields.io/github/stars/sunebi/pi-cliproxyapi?style=flat-square&colorA=121212&colorB=4d9375)](https://github.com/sunebi/pi-cliproxyapi/stargazers) [![forks](https://img.shields.io/github/forks/sunebi/pi-cliproxyapi?style=flat-square&colorA=121212&colorB=4d9375)](https://github.com/sunebi/pi-cliproxyapi/forks) [![code style](https://img.shields.io/badge/code%20style-sunebi-4d9375?style=flat-square&colorA=121212)](https://github.com/sunebi/pi-cliproxyapi)

> CLIProxyAPI models and account quota in pi

```text
claude  3 accounts: 2 ready, 1 out of quota. Next account back in 2d15h.
                        5h                   7d                   Fable                last used
  ● alice@example.com   ━━━━━━─  83% 1:36    ━━━━───  59% 5d10h   ━━━━━━━ 100% 5d10h   1m ago
  ● bob@example.com     ━━━━━━━ 100%         ━━━────  39% 4d20h   ━━━━━━━  97% 4d20h   34m ago
  ● carol@example.com   ━━━━━━━ 100%         ───────   0% 2d15h                        3h ago

codex  1 account: 1 ready.
                        5h                            7d                            last used
  ● dave@example.com    ━━━━━━━━────────  49% 4:00    ━━━━────────────  25% 5d4h    5m ago
```

> [!NOTE]
> This is a fork of [pi-cliproxyapi-provider](https://github.com/router-for-me/pi-cliproxyapi-provider), the pi package by the authors of [CLIProxyAPI](https://github.com/router-for-me/CLIProxyAPI). It adds the `/cliproxyapi` quota overlay and keeps everything else as in the original. It is first of all a **_personal fork_**. Suggestions and ideas are very welcome, but I may decline changes that don't fit my setup.

> [!TIP]
> The original [README](https://github.com/router-for-me/pi-cliproxyapi-provider#readme) documents the config file, environment variables, Fast mode and the model cache. All of it applies here.

## Install

Remove the original package first, because both register the same `cliproxyapi` provider:

```sh
pi remove npm:@router-for-me/pi-cliproxyapi-provider
pi install npm:@sunebi/pi-cliproxyapi
```

Then run `/login cliproxyapi` and enter the CLIProxyAPI address and API key.

## Quota

`/cliproxyapi` shows each account's 5h, 7d and per-model windows, the quota left in each and the time until it resets. Press `r` to refresh and `q` to close.

The numbers come from the [pi-bridge](https://github.com/abix5/pi-cliproxyapi-bridge) plugin, which runs inside CLIProxyAPI and uses the same API key. Without it, the overlay shows HTTP 404.

## Commands

| Command | What it does |
| --- | --- |
| `/login cliproxyapi` | Set the CLIProxyAPI address and API key |
| `/cliproxyapi` | Show account quota |
| `/cliproxyapi-refresh` | Reload the model list from CLIProxyAPI |
| `/fast`, `/ultrafast` | Request a faster service tier on models that support it |
| `/pause`, `/continue` | Hold provider requests and release them |

## License

[MIT](./LICENSE) License © [Router-For.ME](https://github.com/router-for-me) and [Sunebi](https://github.com/sunebi)
