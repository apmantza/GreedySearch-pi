# Contributing to GreedySearch

Thanks for your interest in GreedySearch. Most contributions are small,
focused changes. Read [AGENTS.md](./AGENTS.md) first for project context,
design goals, and runtime conventions.

## Quick links

- [AGENTS.md](./AGENTS.md) — architecture, stealth/recovery policy, testing
- [README.md](./README.md) — concise project overview and install instructions
- [docs/usage.md](./docs/usage.md) — user-facing tool parameters and modes
- [docs/runtime.md](./docs/runtime.md) — runtime commands and Chrome/CDP safety
- [CHANGELOG.md](./CHANGELOG.md) — release history (add an `[Unreleased]` entry)

## Setup

```bash
git clone https://github.com/apmantza/GreedySearch-pi
cd GreedySearch-pi
npm install
npm test
```

The extension runs on Node.js 20.11.0+; its tests need Node.js 22+. `npm test`
runs without Chrome, `npm run test:live` asks the real engines.

## Code style

- Tab-indented JavaScript (matching existing files). TypeScript files in
  `src/tools/` and `index.ts` are pre-transpiled via jiti by Pi — no
  build step is needed.
- All extractors are plain Node ESM scripts (`.mjs`) and import from
  `./common.mjs` and `./consent.mjs`.
- Prefer language-agnostic DOM signals (`data-testid`, `data-*`,
  `aria-*`, OAuth endpoint URLs) over matching English text.
- Never leak query text in process arguments — read it from stdin with
  the `--stdin` flag (`prepareArgs`/`parseArgs` already do this).
- SonarCloud hotspots: avoid ReDoS-prone regex (`[^\]]*` patterns);
  reuse the linear `indexOf` scan style in `parseSourcesFromMarkdown*`.

## Adding a new extractor

The fastest path is to copy `extractors/semantic-scholar.mjs` (smallest
example) and adapt the search URL, result-row selector, and answer
formatter. Engines are wired in three places:

1. **The extractor script** — `extractors/<engine>.mjs`.
   - Import shared helpers from `./common.mjs`:
     `cdp`, `getOrOpenTab`, `waitForSelector`, `waitForStreamComplete`,
     `injectClipboardInterceptor`, `parseArgs`, `prepareArgs`,
     `validateQuery`, `formatAnswer`, `outputJson`, `logStage`,
     `buildEnvelope`, `handleError`.
   - Import from `./consent.mjs` if your engine shows a cookie banner
     or Cloudflare/Copilot verification: `dismissConsent`,
     `handleVerification`.
   - Always emit a result envelope via `buildEnvelope({ engine, mode, ... })`
     on both success and error paths. The orchestrator parses
     `_envelope.lastStage`, `_envelope.mode`, and `_envelope.durationMs`
     for timeouts and recovery decisions.
   - Use `logStage(env, "stage-name", startTime)` at every meaningful
     transition. The wrapper's `60–80s` budget assumes stages like
     `nav`, `consent`, `verification`, `input-wait`, `type-and-submit`,
     `stream-wait`, `extract`.
   - Prefer **single-eval stream/selector waits** (see
     `waitForStreamComplete`/`waitForSelector`) over Node-side polling.
     Under 3+ parallel extractors, CDP contention makes Node polling
     time out.
   - If your engine uses a copy-to-clipboard answer, inject
     `injectClipboardInterceptor(tab, "__myClipboard")` before clicking
     the copy button, then read `window.__myClipboard` via `cdp(["eval", …])`.

2. **A row in `src/engines.mjs`**: its names, extractor, start page and time
   limits, and whether `all` asks it, whether it is asked again in a visible
   Chrome when blocked, and whether it can combine the answers. Everything
   else reads that table. Leave research and academic engines out of `all`
   (no `inCouncil`); users add them in `~/.pi/greedyconfig`.

3. **Tests**:
   - Add what can be checked without the site to the matching file in
     `tests/`; `tests/gemini-page.test.mjs` shows how to check page markup.
   - Add a question to `tests/live/search.test.mjs`, so that a change to
     the site is noticed.

4. **Docs**:
   - Add an `[Unreleased]` entry to `CHANGELOG.md`.
   - Update the engine list in `README.md` and `docs/usage.md`. The tool's
     description and parameters update themselves.

## PR checklist

- [ ] `npm test` passes.
- [ ] At least one live smoke run (visible or headless) per
      `AGENTS.md` → “Useful live smoke checks”.
- [ ] `lens_diagnostics` on changed files: no new warnings beyond
      the pre-existing cyclomatic-complexity advisories on
      `greedy-search-handler.ts`.
- [ ] `CHANGELOG.md` updated under `[Unreleased]`.
- [ ] Tool description/schema and docs mention the new engine.

## Reporting issues

Open an issue on GitHub. For headless-vs-visible behavior, attach
the most recent `greedysearch-visible-recovery.jsonl` entry from
`<tmp>/greedysearch-visible-recovery.jsonl` (queries are never
written to this log).

## License

By contributing, you agree that your contributions will be licensed
under the MIT License.
