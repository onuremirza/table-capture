# ADR 0005: Telegram Bot API notifications

- **Status:** Accepted — shipped in v1.0.0.
- **Context:** A drill-down crawl can run for a long time and can stall (captcha / rate-limit) while
  the user is not watching the popup — which closes as soon as another tab takes focus. The user
  wants an out-of-band ping when a job finishes or gets stuck, without standing up any server or
  account system for a personal-use extension.
- **Decision:** Send notifications via the **Telegram Bot API** directly from the service worker
  (`background/notifier.js`, `__tcNotifier`). The user pastes a **bot token** and a **chat ID** into
  a popup modal; the worker `POST`s to `https://api.telegram.org/bot<token>/sendMessage`
  (`parse_mode: Markdown`, previews disabled). Messages are sent on **job completion**
  (`notifyComplete` — total/done/failed/skipped + source URL) and on **job stall**
  (`notifyBlocked` — reason + progress + "resume from the popup"). A `testNotify` verifies the
  connection. Config is stored under `settings:telegram` in `chrome.storage.local`.
- **Rationale:** Telegram's Bot API is a single authenticated HTTPS call — no OAuth, no backend, no
  push infrastructure — which fits a zero-build, no-server tool (ADR 0001). It reaches the user's
  phone regardless of the browser/popup state, solving the "popup closed, crawl stalled" gap.
- **Consequences:**
  - The bot token and chat ID are stored **in plain text** in `chrome.storage.local`. This is an
    accepted trade-off for a personal tool; it is not a shared/multi-user secret store, and it is
    called out honestly (README, `docs/reviews/round-1.md`). Anyone with local profile access could
    read it.
  - Notifications require the user to create a bot and find their chat ID; the feature is **off until
    configured** and fully optional (`notifier` returns `not_configured` and no-ops).
  - Delivery is best-effort: a failed `fetch` returns `{ok:false}` and does not block the crawl.
