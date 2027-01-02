# How it works

For whoever changes the code behind the engines. [Engines](engines.md) has the pages
themselves.

## From question to answer

1. **Ways in.** Pi (`index.ts`, `src/tools/greedy-search-handler.ts`), MCP
   (`bin/mcp.mjs`) and Pi Roam (`roam/`) all call `runSearch()` in `src/search-bin.mjs`.
   It starts the command line program, `bin/search.mjs`, as a process of its own.
   `src/tool-contract.mjs` has the parameters, results and wording for all of them.
2. **A turn.** `src/search/turn.mjs` lets one search at a time use Chrome, and
   `src/search/launcher.mjs` starts it. `src/time-limit.mjs` starts the search's clock.
3. **The engines.** `src/search/ask-engines.mjs` asks one or several, each in a tab of its
   own. `src/search/visible-retry.mjs` asks the blocked ones again in a window.
4. **The council.** `src/search/council.mjs` merges and ranks the sources
   (`sources.mjs`), reads the best (`fetch-source.mjs`) and has the answers combined
   (`synthesis-runner.mjs`).

When an engine or a source fails, the search goes on with the others.

Pi loads the TypeScript through jiti; nothing is compiled. `node import('./index.ts')`
doesn't behave like Pi, `npx --yes jiti ./index.ts` does.

## Chrome

`src/search/launcher.mjs` is the one place that starts and stops Chrome. Stopping
asks it to close first, so that a fresh sign-in reaches the disk. What else listens on
port 9222 is somebody else's: it is never stopped nor searched with (`chromePid`).

`src/search/profile.mjs` says which Chrome that is and where its profile is, and moves the
profile of older versions there. The mode (`greedysearch-chrome-mode`) is in the system's
temporary folder. `bin/launch-visible.mjs`, `bin/kill-visible.mjs` and
`bin/gschrome.mjs` are older names, kept for scripts that use them.

## Blocked engines

`src/search/visible-retry.mjs` asks blocked engines again in a window, for one engine and for `all` alike. `src/search/recovery.mjs` says which failures count as blocked.

It applies to **Perplexity**, **ChatGPT**, and **Semantic Scholar** (`retryVisible` in `src/engines.mjs`). Google is intentionally not included unless requested.

Recovery triggers include timeout, verification/captcha/Cloudflare/Turnstile, missing input, ask-input, clipboard/copy failures. A sign-in page or a used-up allowance is never asked again: no window changes that.

Important behavior:

- Each blocked engine gets two tries in the window. When it is still blocked, the search waits up to two minutes (`GREEDY_SEARCH_CHALLENGE_WAIT_MS`) for somebody to solve the challenge, and then asks once more.
- `src/search/challenge-detect.mjs` looks at the page for that, not at cookies: Cloudflare's are hidden from the page's own scripts.
- All of it ends in time for the other engines' answers (`src/time-limit.mjs`): with too little time left, an engine is not asked again and nobody is waited for.
- Recovery can run even in `fast` mode because a blocked search otherwise returns no result.
- If nobody solved it, leave visible Chrome open and return a clear rerun instruction instead of killing the browser. In every other case the search goes back to headless and closes its tabs.
- When no window can open, as on a server without a screen, the other engines' answers still come back.

## Research

`src/search/research.mjs` has the order of things and `src/search/research/` the steps;
`rounds.mjs` has one function per step of a round. No API keys: it uses the same engines
and readers as any search, so don't bring in Firecrawl or OpenAI.

- **Scale-aware research** — When `researchScale` (or the CLI `--breadth`/`--iterations`) is at defaults (user didn't specify them), `classifyResearchComplexity()` runs a fast Gemini call to classify the query as simple/moderate/complex. Simple queries ("what is X") are one round with one search, the question itself; they take the same steps as any other run, so there is no second path to keep in step. Moderate queries get adjusted breadth/iterations from the classifier. Complex queries use the full default loop. User-specified `researchScale`/`breadth`/`iterations` always override the classifier. `researchScale` presets live in `src/tool-contract.mjs` (`RESEARCH_SCALE_PRESETS`).
- Research child searches must use `--stdin`; never leak query text in process args.
- Research child searches are serialized even though fetch actions and other round work can run concurrently. Every search child is an `all` fan-out against the same Chrome; one child's visible recovery can kill the Chrome another child is using.
- Child-search stderr is intentionally filtered in `runFastAllSearch()` so page CSS/HTML cannot flood Pi output. Preserve `PROGRESS:*`, `[greedysearch]`, and extractor diagnostic lines only.
- Social/login-wall sources are low-quality citations. `src/search/sources.mjs` applies a −20 `smartScore` penalty to `SOCIAL_HOSTS` entries (facebook, linkedin, x.com, etc.) AND a hard post-sort guardrail that pins all social sources below non-social ones. The composite score formula is `smartScore*3 + engineCount*5 + priority*2 + max(0, 7-rank)`. With the −20 penalty plus the hard guardrail, a social source cannot land as S1 even if it scores highly on every other axis.
- Academic sources (arxiv.org, semanticscholar.org, doi.org) are first-class. `pickAcademicFetchTargets()` in `src/search/research/actions.mjs` injects a `fetchUrl` action for the top academic source when `combinedSources` contains one and no round action is already a `fetchUrl`. This forces PDF/academic content to be fetched and synthesized.
- The open-question ledger is capped at `MAX_OPEN_FOLLOWUPS = 5` per round. Overflow "Discovered gap/follow-up" questions are auto-resolved with evidence rather than carried forward, keeping the floor check (`computeResearchFloor.requiredQuestions`) meaningful.
- If Gemini under-plans fewer queries than requested breadth, the round runs those. When it plans none at all, `fallbackActions()` has searches that fit any question: keep them free of words that only suit one subject. A round with nothing new to ask ends the run (`no_novel_actions`).
- Per-round learning failures should be captured in `_research.rounds[].learningError` instead of aborting the whole run.
- **Provenance sidecar** — `writeResearchBundle()` automatically writes a `provenance.md` alongside the bundle with: date, duration, rounds, sources consulted/fetched/cited, per-cited-source details, URL reachability results, citation audit pass/fail, floor checks, and overall verification status.
- **Citation URL reachability** — After citation audit, `checkCitationUrls()` runs HEAD requests against cited URLs (batched, 6s timeout, concurrency 4) to detect dead links. `runCitationUrlCheck()` runs it and logs the result. Results appear in the provenance sidecar and `_citationUrls` return field. Non-HTTP and bot-protected URLs are skipped gracefully. Uses Mozilla-compat User-Agent; timer cleanup and concurrency guards prevent resource leaks.
- **Source ids stay** — ranking may reorder the sources, but never renumbers an `S#`; a new URL gets an unused one. Pages are deduplicated by URL. The citation audit checks exactly the ids in the answer.
- **JSON from Gemini** — ask with `askForJson` (`src/search/model-json.mjs`), which wants a code block. It is read as strict JSON, then with `jsonrepair`. An answer without a JSON object is an error, not empty evidence.
