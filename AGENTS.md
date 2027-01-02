# GreedySearch-pi Agent Guide

Engineering principles: this project follows the project-neutral rules in https://github.com/apmantza/engineering-principles (PRINCIPLES.md); every agent harness on this machine carries a verbatim copy in its global instruction file. Read them first; this file adds only what is specific to this repository and wins on conflict.

GreedySearch-pi is a Pi package/extension that registers the `greedysearch` tool: a council of AIs to ask for a second opinion or cited research. It is not web search, and its wording must not say so. It automates a dedicated Chrome instance on port `9222` and queries AI/search engines through browser automation (Perplexity, Google AI, ChatGPT, Gemini, and opt-in research engines).

## Design goals

- **Headless-first with visible fallback** — Headless is the default for speed and resource efficiency. When Cloudflare/Turnstile blocks an engine in headless, automatic visible recovery establishes cookies in the shared Chrome profile, then switches back to headless. Subsequent searches benefit from the cached session. Recovery applies to Perplexity, ChatGPT, and Semantic Scholar (Google intentionally excluded).
- **Speed optimizations** — All extractors use tight timeouts: 20s navigation, 10s verification retry (Turnstile never clears in headless, so longer retries are waste), 600ms post-nav settle. Engine budgets are 30s (fast) / 55s (standard) to account for CDP contention from parallel extractors. Solo times: Google 9s, ChatGPT 8s, Perplexity 13s, Gemini 14s.
- **Resilient synthesis** — When one engine fails (even with manual verification), synthesis continues with the engines that succeeded. Source-fetch workers catch individual errors — a single bad URL won't crash the batch.
- **Iterative research mode** — `depth: "research"` / `--depth research` performs a deep-research loop: plan focused queries, run fast multi-engine searches, fetch/dedupe sources, extract compact learnings/gaps/follow-ups with Gemini, and synthesize a final cited report. It should remain no-API-key and reuse GreedySearch engines/fetchers; do not reintroduce Firecrawl/OpenAI dependencies from the reference implementation.
- **Stealth where it matters** — `Page.addScriptToEvaluateOnNewDocument` patches are fire-and-forget for Perplexity/Google (Perplexity's anti-bot detects the aggressive canvas/console patches). Tabs are created blank → stealth injected → extractor navigates, ensuring stealth is active before page load. Keep patches Chrome-like: `navigator.webdriver` should be `undefined`, patched functions should stringify as native code, canvas noise should be stable per page (not random per call), and navigator plugins/mimeTypes/mediaDevices/userAgentData should stay internally consistent with the launch UA.

## Read the docs first

Before changing behavior or using the tool, read the focused docs under `docs/`:

- `docs/usage.md` — tool parameters, search modes, config
- `docs/research.md` — research workflow and bundles
- `docs/runtime.md` — Chrome lifecycle, visible mode, CDP safety
- `docs/development.md` — checks and extractor guidance
- `docs/releases.md` — changelog/release workflow

There is intentionally no Pi skill file; the package exposes only the `greedysearch` tool and keeps agent-facing documentation in `README.md`, `docs/`, and this guide.

## Pi extension/runtime context

- Pi loads extension TypeScript through jiti. Do **not** assume `.ts` files need precompiled `.js` output for Pi runtime.
- `package.json` exposes this package via:
  - `pi.extensions: ["./index.ts"]`
- The main extension entrypoint is `index.ts`.
- Tool registration lives in `src/tools/greedy-search-handler.ts`.
- The CLI is `bin/search.mjs`: it reads the request and hands it on. `src/search/ask-engines.mjs` asks engines, one or several; `src/search/council.mjs` brings the answers of `all` together.
- Engine extractors live in `extractors/`; the one list of engines is `src/engines.mjs`.

## Dedicated Chrome only — never pollute main Chrome

GreedySearch uses its own Chrome profile under the OS temp directory:

- profile: `<tmp>/greedysearch-chrome-profile`
- port: `9222`
- mode marker: `<tmp>/greedysearch-chrome-mode`

Agents must not call raw `bin/cdp.mjs` manually unless `CDP_PROFILE_DIR` is explicitly set to the GreedySearch profile. Prefer the safe wrappers:

```bash
node bin/cdp-greedy.mjs list      # any GreedySearch mode
node bin/cdp-visible.mjs list     # refuses unless GreedySearch Chrome is visible
node bin/cdp-headless.mjs list    # refuses unless GreedySearch Chrome is headless
```

Chrome lifecycle helpers:

```bash
node bin/visible.mjs              # launch visible GreedySearch Chrome
node bin/visible.mjs --status
node bin/visible.mjs --kill       # stop it, visible or headless
node bin/launch.mjs --headless
node bin/launch.mjs --kill        # the same as visible.mjs --kill
```

All of these are thin: `src/search/launcher.mjs` is the one place that finds, starts and stops Chrome, and searches stop it through there too. Stopping asks Chrome to close first, so that a fresh sign-in reaches the disk. What else listens on port 9222 is somebody else's: it is never stopped nor searched with, and the search says so (`chromePid`). `bin/launch-visible.mjs`, `bin/kill-visible.mjs` and `bin/gschrome.mjs` are older names, kept for scripts that use them.

Inside Pi, user-facing commands are registered:

- `/greedy-visible`
- `/greedy-status`
- `/greedy-kill`
- `/set-greedy-locale`

## Headless vs visible behavior

Headless is the default. Visible mode can be forced per call:

```js
greedysearch({ query: "test", engine: "perplexity", visible: true });
greedysearch({ query: "test", engine: "perplexity" });  // headless by default
```

CLI equivalents:

```bash
node bin/search.mjs perplexity "test" --fast --visible
node bin/search.mjs perplexity "test" --fast --always-visible
```

Global env:

```bash
GREEDY_SEARCH_ALWAYS_VISIBLE=1
GREEDY_SEARCH_VISIBLE=1
```

## Research mode

Research mode lives in `src/search/research.mjs` (the order of things) and `src/search/research/` (the steps; `rounds.mjs` has one function per step of a round), and is orchestrated from `bin/search.mjs` before the normal `engine === "all"` path.

Usage:

```js
greedysearch({ query: "topic", depth: "research", researchScale: "standard" });
```

```bash
node bin/search.mjs all --inline --stdin --depth research --breadth 3 --iterations 2 --max-sources 8 <<'EOF'
topic
EOF
```

Important behavior:

- **Scale-aware research** — When `researchScale` (or the CLI `--breadth`/`--iterations`) is at defaults (user didn't specify them), `classifyResearchComplexity()` runs a fast Gemini call to classify the query as simple/moderate/complex. Simple queries ("what is X") are one round with one search, the question itself; they take the same steps as any other run, so there is no second path to keep in step. Moderate queries get adjusted breadth/iterations from the classifier. Complex queries use the full default loop. User-specified `researchScale`/`breadth`/`iterations` always override the classifier. `researchScale` presets live in `src/tool-contract.mjs` (`RESEARCH_SCALE_PRESETS`).
- Research child searches must use `--stdin`; never leak query text in process args.
- Research child searches are serialized even though fetch actions and other round work can run concurrently. Every search child is an `all` fan-out against the same Chrome; parallel children break foreground-sensitive engines, and one child's visible recovery can kill the Chrome another child is using.
- Child-search stderr is intentionally filtered in `runFastAllSearch()` so page CSS/HTML cannot flood Pi output. Preserve `PROGRESS:*`, `[greedysearch]`, and extractor diagnostic lines only.
- Social/login-wall sources are low-quality citations. `src/search/sources.mjs` applies a −20 `smartScore` penalty to `SOCIAL_HOSTS` entries (facebook, linkedin, x.com, etc.) AND a hard post-sort guardrail that pins all social sources below non-social ones. The composite score formula is `smartScore*3 + engineCount*5 + priority*2 + max(0, 7-rank)`. With the −20 penalty plus the hard guardrail, a social source cannot land as S1 even if it scores highly on every other axis.
- Academic sources (arxiv.org, semanticscholar.org, doi.org) are first-class. `pickAcademicFetchTargets()` in `src/search/research/actions.mjs` injects a `fetchUrl` action for the top academic source when `combinedSources` contains one and no round action is already a `fetchUrl`. This forces PDF/academic content to be fetched and synthesized.
- The open-question ledger is capped at `MAX_OPEN_FOLLOWUPS = 5` per round. Overflow "Discovered gap/follow-up" questions are auto-resolved with evidence rather than carried forward, keeping the floor check (`computeResearchFloor.requiredQuestions`) meaningful.
- If Gemini under-plans fewer queries than requested breadth, the round runs those. When it plans none at all, `fallbackActions()` has searches that fit any question: keep them free of words that only suit one subject. A round with nothing new to ask ends the run (`no_novel_actions`).
- Per-round learning failures should be captured in `_research.rounds[].learningError` instead of aborting the whole run.
- **Provenance sidecar** — `writeResearchBundle()` automatically writes a `provenance.md` alongside the bundle with: date, duration, rounds, sources consulted/fetched/cited, per-cited-source details, URL reachability results, citation audit pass/fail, floor checks, and overall verification status.
- **Citation URL reachability** — After citation audit, `checkCitationUrls()` runs HEAD requests against cited URLs (batched, 6s timeout, concurrency 4) to detect dead links. `runCitationUrlCheck()` runs it and logs the result. Results appear in the provenance sidecar and `_citationUrls` return field. Non-HTTP and bot-protected URLs are skipped gracefully. Uses Mozilla-compat User-Agent; timer cleanup and concurrency guards prevent resource leaks.

## Recovery policy

`src/search/visible-retry.mjs` asks blocked engines again in a window, for one engine and for `all` alike. `src/search/recovery.mjs` says which failures count as blocked.

It applies to **Perplexity**, **ChatGPT**, and **Semantic Scholar** (`retryVisible` in `src/engines.mjs`). Google is intentionally not included unless requested.

Recovery triggers include timeout, verification/captcha/Cloudflare/Turnstile, missing input, ask-input, clipboard/copy failures. A sign-in page or a used-up allowance is never asked again: no window changes that.

Important behavior:

- Each blocked engine gets two tries in the window. When it is still blocked, the search waits up to two minutes (`GREEDY_SEARCH_CHALLENGE_WAIT_MS`) for somebody to solve the challenge, and then asks once more.
- `src/search/challenge-detect.mjs` looks at the page for that, not at cookies: Cloudflare's are hidden from the page's own scripts.
- Recovery can run even in `fast` mode because a blocked search otherwise returns no result.
- If nobody solved it, leave visible Chrome open and return a clear rerun instruction instead of killing the browser. In every other case the search goes back to headless and closes its tabs.
- When no window can open, as on a server without a screen, the other engines' answers still come back.

## Engine notes

### Perplexity

Perplexity uses clipboard interception and a language-agnostic copy-button finder. It also participates in headless → visible recovery.

Important: Perplexity's anti-bot system **detects** the aggressive stealth patches (canvas noise, console monkey-patching, CDP Runtime guard). Use fire-and-forget stealth for Perplexity — the basic flags (`--disable-blink-features=AutomationControlled`, `navigator.webdriver` suppression) are sufficient. Tabs are pre-seeded via `Target.createTarget` rather than CDP `Page.navigate`, which is less detectable.

### Google

Google AI Mode is not currently in automatic visible recovery. Respect this unless explicitly asked to change it.

AI Mode citations may be relative `/goto?url=<opaque-token>` links rather than direct external URLs. `extractors/google-ai.mjs` resolves at most six in background tabs with a shared 5s deadline, closes every temporary tab, and drops/logs unresolved redirects instead of returning unfetchable Google URLs. `scripts/smoke-chatgpt-long.mjs` also asserts external Google sources and no leaked `/goto` tabs.

### ChatGPT

ChatGPT participates in headless → visible recovery, but the normal goal is robust headless extraction. In `all` mode, keep the ChatGPT tab foregrounded during stream waits; background tabs can stall and leave only citation/header stubs in the DOM.

Things to know about when modifying the extractor:

1. **Static homepage greeting card** — chatgpt.com has a pre-rendered `[data-message-author-role="assistant"]` greeting ("Hello! How can I help you today?") with `data-turn-start-message="true"` that lives on the page before any conversation happens. All stream-wait and DOM-extract code must find the assistant message that comes AFTER the last user message in DOM order, not the absolute last assistant element. The old 50-char `_minLen` threshold was a safety margin for this card; after the greeting-card skip is in place, `waitForStreamComplete(..., { minLength: 1 })` is safe and short answers like "Hi" no longer burn the full timeout. **Anonymous flow submit needs a foreground tab:** the anonymous landing page (`https://chatgpt.com/`) accepts `form.requestSubmit(send)` and clears the textarea while the tab is `hidden`, but never creates the `/uc/<uuid>` conversation or renders a turn. In `all` mode the ChatGPT tab is created 3rd of 4 and sits in the background, so the anonymous path calls `bringToFront(tab, { required: true })` right before typing/submitting. `waitForAnonymousResponse` also keeps the tab foregrounded: long answers stalled at 0–17 chars when Gemini's keepalive foregrounded its tab, while short answers finished before the foreground was stolen.

2. **Copy button on the wrong target** — `document.querySelectorAll('[data-testid="copy-turn-action-button"]')[buttons.length - 1]` picks the absolute last copy button on the page. When the assistant response is still empty (0 chars) it has no copy button of its own, so the last button is the USER message's copy button — clicking it copies the user's query into the clipboard interceptor and the extractor returns it as a "successful" answer. Find the copy button on the assistant message specifically, and if none exists, click nothing (the DOM fallback handles it).

3. **Anonymous landing textarea IS a usable chat input** — chatgpt.com ships `<textarea name="prompt">` + `button[aria-label="Send message"]` on its anonymous `/uc/<uuid>` chat surface, which works without sign-in for a single-query sandbox. The old `PROSE_SELECTOR = "div.ProseMirror"` only matched signed-in `/c/<uuid>` conversations; if it didn't resolve, the extractor fell through to a body-text regex that incorrectly flagged the page as a login wall. `waitForInput` (`extractors/chatgpt-page.mjs`) watches for both boxes at once. The signed-out one is there before the page's scripts, so it also waits for the send button to be switched on. The anonymous path uses a React-friendly native value setter (plain `.value = ...` is ignored by the controlled component, so the send button stays disabled) and `typeAndSubmitLanding` submits via `form.requestSubmit(send)`. **Response markers (2026-12):** the conversation renders as `<li data-message-role="user|assistant">` turns. The anonymous `/uc/` surface did not expose `data-message-complete` in the 2027-01 live probe, so completion relies on the stop button disappearing plus stable answer text (the attribute is still accepted when present). `extractAnswerAnonymous` reads the last assistant turn's innerText (legacy fallback: `[data-message-author-role="assistant"]`). The old prose-marker slicing on the literal text `"ChatGPT said:"` / `"You said:"` rotted when ChatGPT dropped those labels — do not reintroduce text-marker extraction; role attributes are locale-proof. The footer (`ChatGPT is AI and can make mistakes.`) lives OUTSIDE the turn element, so no truncation is needed. When ChatGPT refuses signed-out questions, `[data-gate-kind="force_login"]` appears within a second of sending, and the extractor reports `login-required` (`extractors/chatgpt-page.mjs`). Do not regress to a body-text regex check for sign-in — the anonymous page renders "Log in" / "Sign up for free" in its nav even though the chat itself works without auth.

4. **Signed-out sources are in a panel** — `readAnonymousSources` opens the menu under the answer, clicks its sources entry and reads `[data-assistant-sources-dialog]`, then the links in the answer. The menu button does nothing just after the answer is written, so it is clicked until the menu is open. The entry ignores clicks from the page (`el.click()`, dispatched events): it needs `clickxy`, with the tab in front. Links in the answer can hide that the panel stayed closed, so check the panel itself after a change here.

`extractors/chatgpt.mjs` uses:

- `Page.bringToFront` while waiting so headless all-mode tabs keep streaming.
- A custom in-browser stream wait that finds the assistant message after the last user message and waits for streaming indicators to clear.
- A DOM fallback that reads the assistant message's innerText (skipping the static greeting card by finding the message after the last user message).
- Guards that reject header/citation stubs, including repeated-domain fragments like `typescriptlang.org` repeated without body text.
- `extractAnswer` throws `blockedBy: "no-response"` when the assistant message never renders content.

### Gemini

Google serves two page layouts at once, and one browser can get both within a minute (seen 2027-01-01). `extractors/gemini-page.mjs` reads either one and lists their markers; `tests/gemini-page.test.mjs` checks it against the markup of both. Keep both until the old one is gone.

`extractors/gemini.mjs`:

1. Waits for the latest answer to have text and for Gemini to stop writing it. Do not use an innerText length threshold: in the old layout the whole `model-response` innerText includes the locale-specific "Gemini said" label, so a short answer like `"Paris"` was 58 chars and never crossed the old 60-char bar, timing out the 45s wait and the 70s hard kill.
2. Keeps the Gemini tab foregrounded while waiting in headless all-mode.
3. Clicks the button that copies the latest answer. The page has many copy buttons (the question, code blocks, links), so the last one on the page is not always the right one.
4. Falls back to the answer's text on the page when the clipboard is empty, echoes the question, or is much shorter than that text. That text has lost its formatting, and JSON is shown as a tree there, so it must stay the exception (`bestAnswer` in `gemini-page.mjs`).
5. Reads the sources from the page each time, because the copied text has none. Each is a button whose address is only in its `jslog` attribute, as base64 of JSON (seen in the old layout; the new one had none to look at). A button for several sources names only the first.
6. Ask it for JSON with `askForJson` (`src/search/model-json.mjs`), which wants a code block. Outside one, Gemini treats JSON as Markdown and `\"` becomes `"`: 0 of 8 answers with quotes in them could be parsed, with one 8 of 8 (2027-01-02).

The same `[data-message-author-role]`-style "find the response after the last user message" pattern used by ChatGPT would not work on Gemini because Gemini does not use `data-message-author-role` attributes — it marks turns with `<model-response>` or `[data-test-id="model-response"]`.

## Tests and smoke checks

Fast automated checks:

```bash
npm test                 # tests/*.test.mjs, one file per area; needs Node 22+
node - <<'NODE'
import { createJiti } from 'file:///C:/Users/R3LiC/AppData/Roaming/npm/node_modules/@earendil-works/pi-coding-agent/node_modules/jiti/lib/jiti.mjs';
const jiti = createJiti(import.meta.url, { interopDefault: true });
const mod = await jiti.import('./index.ts');
console.log('jiti ok', typeof mod.default);
NODE
npm pack --dry-run --json
```

## Stealth checks

Two dedicated tools validate anti-detection:

- **`docs/analysis.md`** — Full CreepJS breakdown with per-signal fixability classification,
  research-backed mitigation analysis, and the architectural ceiling conclusion (Worker UA,
  SwiftShader, Linux fonts require a Chromium fork).
- **`scripts/stealth-check.mjs`** — Automated fingerprint smoke check. Fires Sannysoft,
  Intoli, and CreepJS; reports direct probes for navigator, WebGL, screen, canvas, UA-CH.

```bash
npm run stealth-check        # non-gating informational run
npm run stealth:strict       # exit 1 on any detection
npm run stealth:diff         # compare against stored baseline
npm run stealth:baseline     # alias for --diff
node scripts/stealth-check.mjs --json  # machine-readable output
```

Baseline is auto-saved on first normal run to `~/.greedysearch/stealth-baseline.json`.

Does every engine still answer (about a minute; can run on a schedule, see `docs/development.md`):

```bash
npm run check:engines
```

Live check of every engine, synthesis and research (several minutes, GreedySearch's own Chrome):

```bash
npm run test:live
```

Useful live smoke checks:

```bash
node bin/search.mjs perplexity --inline --stdin --fast --visible <<'EOF'
hello world smoke test
EOF

node bin/launch.mjs --kill
node bin/search.mjs perplexity --inline --stdin --fast <<'EOF'
hello world headless smoke test
EOF

# Long anonymous ChatGPT answer must finish headlessly without visible recovery
node scripts/smoke-chatgpt-long.mjs

node bin/search.mjs all --inline --stdin --depth research --breadth 1 --iterations 1 --max-sources 3 <<'EOF'
What is Lightpanda browser and when should AI agents use it?
EOF

# Scale-aware: simple query should auto-classify as one round with one search
node bin/search.mjs all --inline --stdin --depth research --max-sources 3 2>&1 <<'EOF'
What is Redis
EOF

# Scale-aware: user-specified breadth/iterations bypasses classifier
node bin/search.mjs all --inline --stdin --depth research --breadth 3 --iterations 2 2>&1 <<'EOF'
What is Redis
EOF
```

Safe CDP smoke:

```bash
node bin/visible.mjs
node bin/cdp-visible.mjs list
node bin/cdp-headless.mjs list  # should refuse while visible
node bin/visible.mjs --kill

node bin/launch.mjs --headless
node bin/cdp-headless.mjs list
node bin/cdp-visible.mjs list   # should refuse while headless
node bin/launch.mjs --kill
```

## Release workflow

Releases are fully automated via `.github/workflows/release.yml`. The flow mirrors pi-lens's release pattern and turns a `package.json` version bump into a git tag, GitHub release, and (optionally) an npm publish with no manual steps beyond the initial commit.

### Cutting a release

1. **Bump version** in `package.json` (e.g. `1.9.2` → `2.0.0`).
2. **Add CHANGELOG entries** under `## [Unreleased]` in `CHANGELOG.md`.
3. **Promote the changelog** with `npm run changelog:release` (or `node scripts/changelog-release.mjs X.Y.Z --date YYYY-MM-DD`). This creates the `## [X.Y.Z] — YYYY-MM-DD` section and opens a fresh empty `[Unreleased]` section. The release workflow extracts GitHub release notes from this curated section.
4. **Run local checks** before pushing:

   ```bash
   npm run check:lockfile  # package.json ↔ package-lock.json sync
   npm run lint            # node --check on all .mjs files
   npm test                # unit tests
   ```

5. **Commit and push to master** with a clear conventional message (e.g. `release: 2.0.0`).

### What the CI does on push to master

- **`lint-and-lockfile` job** (Ubuntu, runs first): executes `check:lockfile` + `lint`. Must pass before `install-test` runs.
- **`install-test` job** (matrix: ubuntu/windows/macos, needs `lint-and-lockfile`): packs the tarball, verifies all `pi.extensions` / `files` entries exist in it, installs globally, runs unit tests, and runs `npx jiti ./index.ts` to catch missing dependencies. The `pi-coding-agent` peer-dep absence is expected and ignored.
- **`release` workflow** (runs in parallel with CI, triggered by every push to master):
  - **`prepare` job**: detects the new version by checking that the tag `vX.Y.Z` doesn't exist, verifies the CHANGELOG entry, runs `npm publish --dry-run` (if `NPM_TOKEN` is set). Outputs `should_release` and `has_npm_token` for the downstream jobs.
  - **`release` job** (needs `prepare`, runs only if `should_release == 'true'`): creates the git tag `vX.Y.Z`, pushes it, extracts curated release notes from `CHANGELOG.md`, and creates a GitHub release via `softprops/action-gh-release@v3`.
  - **`publish-npm` job** (needs `prepare` + `release`, runs only if `should_release && has_npm_token`): runs `npm publish` with `NODE_AUTH_TOKEN` from the `NPM_TOKEN` secret.

### Release gating

- The `release` workflow is triggered by every push to master, but only acts if the tag `vX.Y.Z` doesn't already exist. To re-run a failed release, delete the tag locally and remotely (`git tag -d vX.Y.Z && git push origin :refs/tags/vX.Y.Z`) and re-push.
- `NPM_TOKEN` is **optional**. Without it, the release creates a tag and GitHub release but skips `npm publish`. This is useful for testing the release flow without actually publishing, or for repos that don't publish to npm.
- The CI must pass (`lint-and-lockfile` + `install-test`) for the release to be considered healthy, but the `release` workflow itself doesn't gate on CI status — it runs on every master push. If you push a broken commit, the release will still try; rely on the local pre-push checks to catch issues first.

### Manual release

You can also trigger the release workflow manually via the GitHub Actions UI (`workflow_dispatch`). This is useful for re-running a failed release or cutting a release from a non-master branch.

### Versioning guidelines

- **Patch** (`X.Y.Z`): bug fixes, internal refactors, CI changes, dependency updates. The release workflow uses curated notes extracted from `CHANGELOG.md`.
- **Minor** (`X.Y.0`): new features, new extractors, new research engines, new tool parameters. CHANGELOG entries should be detailed.
- **Major** (`X.0.0`): breaking changes to the `greedysearch` tool API, major extractor rewrites, or any change that requires user action to upgrade. CHANGELOG entries should call out migration steps explicitly.

The current version is in `package.json`. The release workflow prints it in the `prepare` job's logs.

## Common pitfalls

- Do not use raw `node bin/cdp.mjs list`; it can attach to the user's main Chrome.
- Do not remove `--stdin` query handling; it prevents query leakage in process lists.
- Do not assume normal `node import('./index.ts')` represents Pi runtime; Pi uses jiti.
- Do not add Google to visible recovery unless explicitly requested.
- Do not reintroduce stale `coding_task` / `deep_research` tool docs; those were folded into `greedysearch`.

## Creating a new extractor

When adding a new engine (e.g. `extractors/chatgpt.mjs`), follow these patterns proven across Perplexity, Gemini, and ChatGPT:

### 1. Reuse `common.mjs` utilities

Import `cdp`, `getOrOpenTab`, `injectClipboardInterceptor`, `waitForSelector`, `waitForStreamComplete`, `buildEnvelope`, `handleError`, `formatAnswer`, `outputJson`, `parseArgs`, `prepareArgs`, `validateQuery` from `./common.mjs`. Do **not** write raw CDP spawn logic.

### 2. Use clipboard interception for source extraction

Inject `navigator.clipboard.writeText` via `injectClipboardInterceptor(tab, GLOBAL_VAR)`, click the engine's copy button, then read `window.GLOBAL_VAR`. This captures the engine's native markdown output including source links. Add a reference-style link parser (`parseSourcesFromMarkdownRefStyle`) if the engine uses `[text][1]` + `[1]: url "title"` format.

### 3. Single-eval stream wait (critical for `all` mode)

**Never** poll the DOM from Node.js with `while (Date.now() < deadline) { await cdp(["eval", ...]); await sleep(800) }`. Under CDP contention from 3+ parallel extractors, your 800ms poll becomes 5-10s real-time and you timeout.

Instead, fire **one** `Runtime.evaluate` with `awaitPromise: true` that contains the entire polling loop inside the browser. Examples:

- `waitForStreamComplete(tab, { selector: "document.body" })` — monitors text length stability
- Custom single-eval promise that polls copy-button count and resolves when stable

This is the difference between ChatGPT timing out at 60s (Node polling) and finishing in 8s (single-eval + shared `waitForStreamComplete`).

### 4. Language-agnostic selectors

Never match on English text (`innerText.includes("Sign in")`). Use:

- Data attributes (`data-testid`, `data-mat-icon-name`)
- DOM structure (`div.ProseMirror`, `textarea[name="prompt-textarea"]`)
- OAuth endpoint URLs in `href` (`login.microsoftonline.com`)

### 5. Give it a row in `src/engines.mjs`

That table is the only list of engines: names, extractor, start page, time limits, whether `all` asks it (`inCouncil`), whether it is asked again in a visible Chrome when blocked (`retryVisible`), whether its answers always have sources (`citesSources`), and whether it can combine the answers (`canSynthesize`). The tool's parameters, results and description, the CLI, progress lines and retries read it. It is loaded in the host's process, so it must import nothing and do nothing when loaded.

### 6. Headless fast-fail for anti-bot

If the engine is Cloudflare-protected, add a snap/accessibility-tree check at the top of `extractAnswer` when `GREEDY_SEARCH_HEADLESS === "1"`. Fast-fail immediately (return error) so `search.mjs` can trigger visible recovery instead of burning the full timeout.

### 7. Update docs

- `README.md` and focused docs under `docs/` — engine list and behavior
- `CHANGELOG.md` — under `[Unreleased]`

## Extractor timeout budgets

All extractors share these timeouts (kept tight — solo runs complete in 9-16s):

| Step                | Timeout                                                          | Notes                                                                  |
| ------------------- | ---------------------------------------------------------------- | ---------------------------------------------------------------------- |
| Navigation          | 20s                                                              | CDP `Page.navigate` → `loadEventFired` → `readyState:complete`         |
| Post-nav settle     | 600ms                                                            | React hydration buffer                                                 |
| Verification retry  | 10s                                                              | Turnstile never clears in headless; longer = waste                     |
| Input selector wait | 8-15s                                                            | In-browser polling, no CDP traffic                                     |
| Stream completion   | 20s Perplexity; 50s/35s ChatGPT anonymous/signed-in; 45s Gemini | In-browser polls; ChatGPT/Gemini stay foregrounded in all mode.        |
| Engine hard kill    | 70s normal; 35s fast; 90s ChatGPT                                | Outer `runExtractor` budget; short answers return on completion.       |

CDP daemon internal `TIMEOUT`: **90s** (must exceed longest `Runtime.evaluate` call).
