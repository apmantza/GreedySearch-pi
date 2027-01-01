# Greedy Search

Multi-engine AI web search and cited research for Pi Roam. Native plugin inside the `@apmantza/greedysearch-pi` package.

## Install

```sh
pi-roam plugin install npm:@apmantza/greedysearch-pi
```

Requires Pi Roam 1.12+ and a machine with Google Chrome/Chromium available (GreedySearch runs a dedicated local Chrome on port 9222).

## What it adds

**Agent tool** (code mode): `greedysearch__tools__search`

Searches the live web via Perplexity, Google AI, ChatGPT, and Gemini (no API keys). Optional Semantic Scholar is supported by the underlying engine config.

- `engine="all"` (default): fans out to configured engines and fetches top sources.
- `synthesize: true`: adds a synthesis pass over multi-engine results.
- `depth: "research"`: runs iterative, cited research (long-running).
- `visible: true`: uses a visible Chrome window for this run (useful for login/captcha).

The tool returns typed JSON (the search envelope), including `_needsHumanVerification` when a manual challenge must be solved.

```js
const r = await tools.greedysearch__tools__search({ query: "Cloudflare Turnstile headless detection", engine: "all" });
return r._sources ?? r;
```

**Settings** (per workspace): enable/disable the tool, default locale, and default visible/headless mode.

## Notes

- Searches run against a shared local Chrome profile (`/tmp/greedysearch-chrome-profile`); concurrent plugin calls are serialized.
- Headless is the default. If a run requires manual verification, solve it in the opened Chrome window and rerun.
- Research mode can take several minutes.
