# Engines

How the engines' pages are read, for whoever changes an extractor or adds one.
`src/engines.mjs` is the one list of engines; each has a script in `extractors/`.

- [Rules](#rules)
- [Add an engine](#add-an-engine)
- [Time limits](#time-limits)
- [Tabs in the background](#tabs-in-the-background)
- [Perplexity](#perplexity), [Google](#google), [ChatGPT](#chatgpt), [Gemini](#gemini)
- [Stealth](#stealth)

## Rules

1. **Wait inside the page.** One `Runtime.evaluate` with `awaitPromise: true` holds the
   whole wait (`waitForSelector`, `waitForStreamComplete`). Don't poll from Node: with
   several engines at once, a look every 800 ms takes 5 to 10 s, and the time runs out.
   ChatGPT went from timing out at 60 s to 8 s this way.
2. **No words of the page's language.** Use data attributes (`data-testid`,
   `data-mat-icon-name`), structure (`div.ProseMirror`), or sign-in addresses in links
   (`login.microsoftonline.com`), never `innerText.includes("Sign in")`.
3. **Take the answer from the copy button** where there is one: it gives the engine's own
   Markdown with its links. `injectClipboardInterceptor(tab, NAME)`, click, then read
   `window[NAME]`. `parseSourcesFromMarkdownRefStyle` reads `[text][1]` links.
4. **Use `extractors/common.mjs`**, and `consent.mjs` for cookie banners and challenges.
   Don't start `cdp.mjs` yourself.
5. **Don't bring a tab to the front** ([why](#tabs-in-the-background)).
6. **The question never goes into the program's arguments**, where others can read it.
   `prepareArgs` and `parseArgs` take it from stdin.
7. **Fail fast when blocked in headless Chrome.** A Turnstile never clears there; an
   early error leaves time to try again in a window.

## Add an engine

1. **Write `extractors/<engine>.mjs`.** `semantic-scholar.mjs` is the smallest example.
   Give a result with `buildEnvelope({ engine, mode, ... })`, whether it worked or not:
   time limits and retries read `_envelope.lastStage`, `mode` and `durationMs`. Call
   `logStage(env, "stream-wait", startTime)` at each step.
2. **Give it a row in `src/engines.mjs`.** The fields are explained there. The tool, the
   command line, progress lines and retries follow from it. A research or academic engine
   stays out of `all` (no `inCouncil`); people add it in `~/.pi/greedyconfig`. The module
   is loaded in the host's process, so it must import nothing and do nothing.
3. **Test it.** What can be checked without the site goes into `tests/`
   (`tests/gemini-page.test.mjs` shows how to check a page's markup), and a question into
   `tests/live/search.test.mjs`. Then run `npm run check:engines -- <engine>`.
4. **Name it** in `docs/usage.md` and `CHANGELOG.md`, and in `README.md` if `all` asks it.

## Time limits

Kept tight: alone, an engine takes 9 to 16 s.

All extractors share these timeouts (kept tight — solo runs complete in 9-16s):

| Step                | Timeout                                                          | Notes                                                                  |
| ------------------- | ---------------------------------------------------------------- | ---------------------------------------------------------------------- |
| Navigation          | 20s                                                              | CDP `Page.navigate` → `loadEventFired` → `readyState:complete`         |
| Post-nav settle     | 600ms                                                            | React hydration buffer                                                 |
| Verification retry  | 10s                                                              | Turnstile never clears in headless; longer = waste                     |
| Input selector wait | 8-15s                                                            | In-browser polling, no CDP traffic                                     |
| Stream completion   | 20s Perplexity; 50s/35s ChatGPT anonymous/signed-in; 45s Gemini | In-browser polls; the same budgets with several tabs open.             |
| Engine hard kill    | 70s normal; 35s fast; 90s ChatGPT                                | Outer `runExtractor` budget; short answers return on completion.       |

`src/engines.mjs` has the hard limits. A single `Runtime.evaluate` may take 90 s
(`TIMEOUT` in `bin/cdp.mjs`).

## Tabs in the background

Chrome draws only the tab in front, and Gemini and ChatGPT stop writing in any other: with another tab kept in front, Gemini gave 80 characters of a 600-word answer (2027-01-02). `bin/cdp.mjs` therefore turns on `Emulation.setFocusEmulationEnabled` when it connects to a tab, so that each one behaves as if it were in front. Do not add `Page.bringToFront` to an extractor: only one tab can be in front, and engines that each want it take it from one another (#74).

## Perplexity

Perplexity uses clipboard interception and a language-agnostic copy-button finder. It also participates in headless → visible recovery.

Important: Perplexity's anti-bot system **detects** the aggressive stealth patches (canvas noise, console monkey-patching, CDP Runtime guard). Use fire-and-forget stealth for Perplexity — the basic flags (`--disable-blink-features=AutomationControlled`, `navigator.webdriver` suppression) are sufficient. Tabs are pre-seeded via `Target.createTarget` rather than CDP `Page.navigate`, which is less detectable.

## Google

Google AI Mode is not currently in automatic visible recovery. Respect this unless explicitly asked to change it.

AI Mode citations may be relative `/goto?url=<opaque-token>` links rather than direct external URLs. `extractors/google-ai.mjs` resolves at most six in background tabs with a shared 5s deadline, closes every temporary tab, and drops/logs unresolved redirects instead of returning unfetchable Google URLs. `scripts/smoke-chatgpt-long.mjs` also asserts external Google sources and no leaked `/goto` tabs.

## ChatGPT

ChatGPT participates in headless → visible recovery, but the normal goal is robust headless extraction.

Things to know about when modifying the extractor:

1. **Static homepage greeting card** — chatgpt.com has a pre-rendered `[data-message-author-role="assistant"]` greeting ("Hello! How can I help you today?") with `data-turn-start-message="true"` that lives on the page before any conversation happens. All stream-wait and DOM-extract code must find the assistant message that comes AFTER the last user message in DOM order, not the absolute last assistant element. The old 50-char `_minLen` threshold was a safety margin for this card; after the greeting-card skip is in place, `waitForStreamComplete(..., { minLength: 1 })` is safe and short answers like "Hi" no longer burn the full timeout.

2. **Copy button on the wrong target** — `document.querySelectorAll('[data-testid="copy-turn-action-button"]')[buttons.length - 1]` picks the absolute last copy button on the page. When the assistant response is still empty (0 chars) it has no copy button of its own, so the last button is the USER message's copy button — clicking it copies the user's query into the clipboard interceptor and the extractor returns it as a "successful" answer. Find the copy button on the assistant message specifically, and if none exists, click nothing (the DOM fallback handles it).

3. **Anonymous landing textarea IS a usable chat input** — chatgpt.com ships `<textarea name="prompt">` + `button[aria-label="Send message"]` on its anonymous `/uc/<uuid>` chat surface, which works without sign-in for a single-query sandbox. The old `PROSE_SELECTOR = "div.ProseMirror"` only matched signed-in `/c/<uuid>` conversations; if it didn't resolve, the extractor fell through to a body-text regex that incorrectly flagged the page as a login wall. `waitForInput` (`extractors/chatgpt-page.mjs`) watches for both boxes at once. The signed-out one is there before the page's scripts, so it also waits for the send button to be switched on. The anonymous path uses a React-friendly native value setter (plain `.value = ...` is ignored by the controlled component, so the send button stays disabled) and `typeAndSubmitLanding` submits via `form.requestSubmit(send)`. **Response markers (2026-12):** the conversation renders as `<li data-message-role="user|assistant">` turns. The anonymous `/uc/` surface did not expose `data-message-complete` in the 2027-01 live probe, so completion relies on the stop button disappearing plus stable answer text (the attribute is still accepted when present). `extractAnswerAnonymous` reads the last assistant turn's innerText (legacy fallback: `[data-message-author-role="assistant"]`). The old prose-marker slicing on the literal text `"ChatGPT said:"` / `"You said:"` rotted when ChatGPT dropped those labels — do not reintroduce text-marker extraction; role attributes are locale-proof. The footer (`ChatGPT is AI and can make mistakes.`) lives OUTSIDE the turn element, so no truncation is needed. When ChatGPT refuses signed-out questions, `[data-gate-kind="force_login"]` appears within a second of sending, and the extractor reports `login-required` (`extractors/chatgpt-page.mjs`). Do not regress to a body-text regex check for sign-in — the anonymous page renders "Log in" / "Sign up for free" in its nav even though the chat itself works without auth.

4. **Signed-out sources are in a panel** — `readAnonymousSources` opens the menu under the answer, clicks its sources entry and reads `[data-assistant-sources-dialog]`, then the links in the answer. The menu button does nothing just after the answer is written, so it is clicked until the menu is open. The entry ignores clicks from the page (`el.click()`, dispatched events): it needs `clickxy`. Links in the answer can hide that the panel stayed closed, so check the panel itself after a change here.

`extractors/chatgpt.mjs` uses:

- A custom in-browser stream wait that finds the assistant message after the last user message and waits for streaming indicators to clear.
- A DOM fallback that reads the assistant message's innerText (skipping the static greeting card by finding the message after the last user message).
- Guards that reject header/citation stubs, including repeated-domain fragments like `typescriptlang.org` repeated without body text.
- `extractAnswer` throws `blockedBy: "no-response"` when the assistant message never renders content.

## Gemini

Google serves two page layouts at once, and one browser can get both within a minute (seen 2027-01-01). `extractors/gemini-page.mjs` reads either one and lists their markers; `tests/gemini-page.test.mjs` checks it against the markup of both. Keep both until the old one is gone.

`extractors/gemini.mjs`:

1. Waits for the latest answer to have text and for Gemini to stop writing it. Do not use an innerText length threshold: in the old layout the whole `model-response` innerText includes the locale-specific "Gemini said" label, so a short answer like `"Paris"` was 58 chars and never crossed the old 60-char bar, timing out the 45s wait and the 70s hard kill.
2. Clicks the button that copies the latest answer. The page has many copy buttons (the question, code blocks, links), so the last one on the page is not always the right one.
3. Falls back to the answer's text on the page when the clipboard is empty, echoes the question, or is much shorter than that text. That text has lost its formatting, and JSON is shown as a tree there, so it must stay the exception (`bestAnswer` in `gemini-page.mjs`).
4. Reads the sources from the page each time, because the copied text has none. Each is a button whose address is only in its `jslog` attribute, as base64 of JSON (seen in the old layout; the new one had none to look at). A button for several sources names only the first.
5. Ask it for JSON with `askForJson` (`src/search/model-json.mjs`), which wants a code block. Outside one, Gemini treats JSON as Markdown and `\"` becomes `"`: 0 of 8 answers with quotes in them could be parsed, with one 8 of 8 (2027-01-02).

The same `[data-message-author-role]`-style "find the response after the last user message" pattern used by ChatGPT would not work on Gemini because Gemini does not use `data-message-author-role` attributes — it marks turns with `<model-response>` or `[data-test-id="model-response"]`.

## Stealth

`Page.addScriptToEvaluateOnNewDocument` patches are fire-and-forget for Perplexity/Google (Perplexity's anti-bot detects the aggressive canvas/console patches). Tabs are created blank → stealth injected → extractor navigates, ensuring stealth is active before page load. Keep patches Chrome-like: `navigator.webdriver` should be `undefined`, patched functions should stringify as native code, canvas noise should be stable per page (not random per call), and navigator plugins/mimeTypes/mediaDevices/userAgentData should stay internally consistent with the launch UA.

What can be hidden and what can't is in [analysis.md](analysis.md), measured on
2026-07-04.

```bash
npm run stealth-check        # non-gating informational run
npm run stealth:strict       # exit 1 on any detection
npm run stealth:diff         # compare against stored baseline
npm run stealth:baseline     # alias for --diff
node scripts/stealth-check.mjs --json  # machine-readable output
```

Baseline is auto-saved on first normal run to `~/.greedysearch/stealth-baseline.json`.
