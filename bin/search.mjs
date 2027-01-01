#!/usr/bin/env node

// search.mjs - unified CLI for GreedySearch extractors
//
// Usage:
//   node search.mjs <engine> "<query>"
//   node search.mjs all "<query>"
//
// Engines:
//   perplexity | pplx | p
//   google     | g
//   gemini     | gem
//   all        - fan-out to all engines in parallel
//
// Output: JSON to stdout, errors to stderr
//
// Examples:
//   node search.mjs p "what is memoization"
//   node search.mjs gem "latest React features"
//   node search.mjs all "how does TCP congestion control work"

import { appendFileSync, existsSync, readFileSync } from "node:fs";
import {
	ENGINES_TEXT_CLI,
	RESEARCH_SCALE_PRESETS,
	renderCliHelp,
} from "../src/tool-contract.mjs";
// Config file for user defaults
import { homedir } from "node:os";
import { join } from "node:path";
import {
	cdp,
	closeTab,
	closeTabs,
	ensureChrome,
	killHeadlessChrome,
	openNewTab,
	touchActivity,
} from "../src/search/chrome.mjs";
import {
	ALL_ENGINES,
	ENGINES,
	SYNTHESIZER,
	VISIBLE_RECOVERY_LOG,
} from "../src/search/constants.mjs";
import { runExtractor } from "../src/search/engines.mjs";
import {
	fetchMultipleSources,
	fetchTopSource,
} from "../src/search/fetch-source.mjs";
import { waitForChallengeCleared } from "../src/search/challenge-detect.mjs";
import { writeSourcesToFiles } from "../src/search/file-sources.mjs";
import { writeOutput } from "../src/search/output.mjs";
import {
	findHeadlessBlockedEngines,
	isHeadlessBlockedResult,
	isManualVerificationError,
	isNonRecoverableBlockedBy,
} from "../src/search/recovery.mjs";
import {
	buildSourceRegistry,
	mergeFetchDataIntoSources,
} from "../src/search/sources.mjs";
import { buildConfidence } from "../src/search/synthesis.mjs";
import {
	getSynthesisStartUrl,
	normalizeSynthesizer,
	synthesizeResults,
} from "../src/search/synthesis-runner.mjs";
import { normalizeQuery } from "../src/search/query.mjs";
import { runResearchMode } from "../src/search/research.mjs";
import { minimizeViaCDP } from "../src/search/minimize.mjs";
import { takeTurn } from "../src/search/turn.mjs";
import {
	cdpIsAvailable as brokerCdpIsAvailable,
	ensureWarmPool,
	warmPoolStats,
} from "../src/search/cdp-broker.mjs";

const CONFIG_DIR = join(homedir(), ".config", "greedysearch");
const CONFIG_FILE = join(CONFIG_DIR, "config.json");

function loadUserConfig() {
	try {
		if (existsSync(CONFIG_FILE)) {
			return JSON.parse(readFileSync(CONFIG_FILE, "utf8"));
		}
	} catch {
		// Ignore errors
	}
	return {};
}

function logVisibleRecovery(event) {
	try {
		appendFileSync(
			VISIBLE_RECOVERY_LOG,
			`${JSON.stringify({ at: new Date().toISOString(), ...event })}\n`,
			"utf8",
		);
	} catch {
		// Best-effort diagnostics only. Never fail a search because logging failed.
	}
}

/** Read query/prompt from stdin (used with --stdin to avoid command-line leakage) */
async function readStdin() {
	return new Promise((resolve) => {
		let data = "";
		process.stdin.setEncoding("utf8");
		process.stdin.on("data", (chunk) => (data += chunk));
		process.stdin.on("end", () => resolve(data.trim()));
		if (process.stdin.isTTY) resolve("");
	});
}

// ─── Main ──────────────────────────────────────────────────────────────────

async function main() {
	const args = process.argv.slice(2);
	if (args.length < 2 || args[0] === "--help") {
		process.stderr.write(
			`${[
				'Usage: node search.mjs <engine> "<query>"',
				"",
				`Engines: ${ENGINES_TEXT_CLI}`,
				"",
				renderCliHelp(),
				"",
				"Examples:",
				'  node search.mjs all "Node.js streams"              # Grounded: engines + fetched sources',
				'  node search.mjs all "Node.js streams" --synthesize # Add Gemini synthesis',
				'  node search.mjs all "quick check" --fast           # Legacy fast: no sources/synthesis',
				'  node search.mjs all "browser automation" --research --breadth 3 --iterations 2',
				'  node search.mjs p "what is memoization"            # Single engine search',
			].join("\n")}\n`,
		);
		process.exit(1);
	}

	const alwaysVisible =
		args.includes("--visible") ||
		args.includes("--always-visible") ||
		process.env.GREEDY_SEARCH_ALWAYS_VISIBLE === "1";
	if (alwaysVisible) {
		process.env.GREEDY_SEARCH_VISIBLE = "1";
		process.env.GREEDY_SEARCH_ALWAYS_VISIBLE = "1";
		delete process.env.GREEDY_SEARCH_HEADLESS;
	} else if (process.env.GREEDY_SEARCH_VISIBLE !== "1") {
		// Establish the desired mode BEFORE ensureChrome() so a stale visible
		// recovery browser is switched back to headless before research planning
		// and Gemini synthesis tabs are opened.
		process.env.GREEDY_SEARCH_HEADLESS = "1";
	}

	// A research child searches within its parent's turn.
	if (!process.env.GREEDY_SEARCH_RESEARCH_CHILD) {
		await takeTurn();
		process.stderr.write("PROGRESS:turn:start\n");
	}
	await ensureChrome();

	// Track activity for headless idle timeout
	touchActivity();

	const depthIdx = args.indexOf("--depth");
	const legacyDepth =
		depthIdx !== -1 && args[depthIdx + 1]
			? args[depthIdx + 1].toLowerCase()
			: null;
	const engineArg = args.find((a) => !a.startsWith("--"))?.toLowerCase();
	const researchMode =
		args.includes("--research") ||
		args.includes("--deep-research") ||
		legacyDepth === "research";
	const legacyFast = args.includes("--fast") || legacyDepth === "fast";
	const legacySynthesisDepth =
		legacyDepth === "standard" ||
		legacyDepth === "deep" ||
		args.includes("--deep");
	const shouldFetchSources = engineArg === "all" && !legacyFast;
	const shouldSynthesize =
		engineArg === "all" &&
		!legacyFast &&
		(args.includes("--synthesize") || legacySynthesisDepth);
	const groundedSynthesis = legacyDepth === "deep" || args.includes("--deep");

	if (args.includes("--deep-research")) {
		process.stderr.write(
			"[greedysearch] --deep-research is deprecated; use --research or --depth research\n",
		);
	}
	if (legacySynthesisDepth) {
		process.stderr.write(
			"[greedysearch] depth fast|standard|deep is deprecated; use default grounded search plus --synthesize when needed\n",
		);
	}

	const synthesizerIdx = args.indexOf("--synthesizer");
	const synthesizer = normalizeSynthesizer(
		synthesizerIdx === -1 ? SYNTHESIZER : args[synthesizerIdx + 1],
	);

	const full = args.includes("--full");
	const short = !full;
	const fetchSource = args.includes("--fetch-top-source");
	const inline = args.includes("--inline");
	const breadthIdx = args.indexOf("--breadth");
	const iterationsIdx = args.indexOf("--iterations");
	const maxSourcesIdx = args.indexOf("--max-sources");
	let researchBreadth = breadthIdx === -1 ? undefined : args[breadthIdx + 1];
	let researchIterations =
		iterationsIdx === -1 ? undefined : args[iterationsIdx + 1];
	let researchMaxSources =
		maxSourcesIdx === -1 ? undefined : args[maxSourcesIdx + 1];
	// --research-scale <quick|standard|deep> expands to the per-axis knobs; an
	// explicit --breadth/--iterations/--max-sources flag always wins over the
	// preset. Expansion happens here (the one place the CLI parses flags) so
	// the tool/MCP surfaces only ever pass the single scale value.
	const scaleIdx = args.indexOf("--research-scale");
	if (scaleIdx !== -1) {
		const scaleRaw = args[scaleIdx + 1];
		const preset = RESEARCH_SCALE_PRESETS[String(scaleRaw ?? "").toLowerCase()];
		if (!preset) {
			process.stderr.write(
				`[greedysearch] Unknown --research-scale "${scaleRaw ?? ""}" (expected quick|standard|deep) — ignoring.\n`,
			);
		} else {
			researchBreadth ??= preset.breadth;
			researchIterations ??= preset.iterations;
			researchMaxSources ??= preset.maxSources;
		}
	}
	const researchOutDirIdx = args.indexOf("--research-out-dir");
	const researchOutDir =
		researchOutDirIdx === -1 ? undefined : args[researchOutDirIdx + 1];
	const writeResearchBundle = !args.includes("--no-research-bundle");
	const outIdx = args.indexOf("--out");
	const outFile = outIdx === -1 ? null : args[outIdx + 1];

	// Locale handling: CLI flag > env var > config file > default (en)
	const localeIdx = args.indexOf("--locale");
	const envLocale = process.env.GREEDY_SEARCH_LOCALE;
	const userConfig = loadUserConfig();
	let locale = "en"; // Default to English

	if (localeIdx !== -1 && args[localeIdx + 1]) {
		locale = args[localeIdx + 1];
	} else if (envLocale) {
		locale = envLocale;
	} else if (userConfig.locale) {
		locale = userConfig.locale;
	}
	const rest = args.filter(
		(a, i) =>
			a !== "--full" &&
			a !== "--short" &&
			a !== "--fast" &&
			a !== "--fetch-top-source" &&
			a !== "--synthesize" &&
			a !== "--deep-research" &&
			a !== "--deep" &&
			a !== "--research" &&
			a !== "--inline" &&
			a !== "--stdin" &&
			a !== "--headless" &&
			a !== "--visible" &&
			a !== "--always-visible" &&
			a !== "--depth" &&
			a !== "--synthesizer" &&
			a !== "--out" &&
			a !== "--locale" &&
			a !== "--breadth" &&
			a !== "--iterations" &&
			a !== "--max-sources" &&
			a !== "--research-out-dir" &&
			a !== "--no-research-bundle" &&
			a !== "--help" &&
			(depthIdx === -1 || i !== depthIdx + 1) &&
			(synthesizerIdx === -1 || i !== synthesizerIdx + 1) &&
			(outIdx === -1 || i !== outIdx + 1) &&
			(localeIdx === -1 || i !== localeIdx + 1) &&
			(breadthIdx === -1 || i !== breadthIdx + 1) &&
			(iterationsIdx === -1 || i !== iterationsIdx + 1) &&
			(maxSourcesIdx === -1 || i !== maxSourcesIdx + 1) &&
			(researchOutDirIdx === -1 || i !== researchOutDirIdx + 1),
	);
	const engine = rest[0]?.toLowerCase();
	// Read query from stdin when --stdin flag is set (avoids leaking query in process table)
	const useStdin = args.includes("--stdin");
	let query;
	if (useStdin) {
		query = await readStdin();
	} else {
		query = rest.slice(1).join(" ");
	}

	if (researchMode) {
		if (engine !== "all") {
			process.stderr.write(
				`[greedysearch] Research mode uses all engines; ignoring engine "${engine}".\n`,
			);
		}
		const out = await runResearchMode({
			query: normalizeQuery(query),
			breadth: researchBreadth,
			iterations: researchIterations,
			maxSources: researchMaxSources,
			locale,
			short,
			writeBundle: writeResearchBundle,
			researchOutDir,
		});
		writeOutput(out, outFile, {
			inline,
			synthesize: true,
			query,
		});
		return;
	}

	if (engine === "all") {
		// Warm CDP broker — ported from pi-webaio browser-pool: keep Chrome hot + tabs warm
		try {
			const poolOk = await brokerCdpIsAvailable();
			if (poolOk) {
				await ensureWarmPool(ALL_ENGINES.length);
				if (process.env.PI_TIMING === "1") {
					const stats = warmPoolStats();
					process.stderr.write(
						`[greedysearch] warm pool: ${stats.idle} idle / ${stats.total} total${stats.degradedNotice ? ` — ${stats.degradedNotice}` : ""}\n`,
					);
				}
			}
		} catch {}
		await cdp(["list"]); // refresh pages cache

		// Create fresh tabs for each engine in parallel, seeded directly to the
		// engine homepage so extractors can skip the initial navigation.
		const ENGINE_START_URLS = {
			perplexity: "https://www.perplexity.ai/",
			google: "https://www.google.com/",
			chatgpt: "https://chatgpt.com/",
			gemini: "https://gemini.google.com/app",
			"semantic-scholar": "https://www.semanticscholar.org/",
			semanticscholar: "https://www.semanticscholar.org/",
			s2: "https://www.semanticscholar.org/",
		};
		const engineTabs = await Promise.all(
			ALL_ENGINES.map((e) => openNewTab(ENGINE_START_URLS[e])),
		);
		// Refresh cache so the new tabs are discoverable by cdp.mjs
		await cdp(["list"]);

		// Time-bounded per-engine extraction so slow engines don't stall the batch.
		const engineTimeoutFor = (engineName) => {
			// Research-length ChatGPT answers can stream for ~40s after a ~10s
			// navigation/submit. Short answers still return as soon as the stop
			// button disappears; this is only the outer hard-kill budget.
			if (engineName === "chatgpt") return 90000;
			return legacyFast ? 35000 : 70000;
		};

		try {
			const results = await Promise.allSettled(
				ALL_ENGINES.map((e, i) =>
					runExtractor(
						ENGINES[e],
						normalizeQuery(query),
						engineTabs[i],
						short,
						engineTimeoutFor(e),
						locale,
					)
						.then((r) => {
							process.stderr.write(`PROGRESS:${e}:done\n`);
							return { engine: e, ...r };
						})
						.catch((err) => {
							// Do not emit PROGRESS:error yet: Perplexity may recover in
							// visible mode. Emit the final status after recovery has run.
							throw err;
						}),
				),
			);

			const out = {};
			for (let i = 0; i < results.length; i++) {
				const r = results[i];
				if (r.status === "fulfilled") {
					out[r.value.engine] = r.value;
				} else {
					const err = r.reason;
					const msg = err?.message || "unknown error";
					out[ALL_ENGINES[i]] = {
						error: msg,
						// Keep the extractor's structured classification on the result
						// record: the recovery policy inspects `_envelope.blockedBy`,
						// and dropping it made findHeadlessBlockedEngines fall back
						// to regexes over raw stderr — which contains stage names
						// like "verification" and turned a classified account wall
						// (blockedBy: login-required) into a bogus recovery candidate.
						...(err?.envelope ? { _envelope: err.envelope } : {}),
					};
					if (err?.lastStage) {
						process.stderr.write(
							`[greedysearch] ${ALL_ENGINES[i]} failed at stage '${err.lastStage}': ${msg}\n`,
						);
					}
					if (err?.partialErr) {
						process.stderr.write(
							`[greedysearch] ${ALL_ENGINES[i]} tail stderr:\n${err.partialErr}\n`,
						);
					}
				}
			}

			// Cloudflare/verification recovery: if Perplexity (or another recovery
			// in headless mode, retry in visible Chrome to establish cookies,
			// then continue headless with the profile now carrying valid session state.
			// Recovery is allowed even in fast mode because verification failure would
			// otherwise produce no usable result.
			const recoveryCandidates = findHeadlessBlockedEngines(out);

			if (
				recoveryCandidates.length > 0 &&
				process.env.GREEDY_SEARCH_VISIBLE !== "1"
			) {
				logVisibleRecovery({
					scope: "all",
					phase: "start",
					engines: recoveryCandidates,
					reasons: Object.fromEntries(
						recoveryCandidates.map((engineName) => [
							engineName,
							{
								error: out[engineName]?.error || null,
								envelope: out[engineName]?._envelope || null,
							},
						]),
					),
				});
				process.stderr.write(
					`[greedysearch] 🔓 Headless ${recoveryCandidates.join(", ")} search hit timeout/verification/antibot signals — retrying visible to establish cookies...\n`,
				);
				for (const blockedEngine of recoveryCandidates) {
					process.stderr.write(
						`[greedysearch] ${blockedEngine} recovery starting in visible mode...\n`,
					);
				}
				// Close headless tabs, kill headless Chrome
				await closeTabs(engineTabs);
				await killHeadlessChrome();
				process.env.GREEDY_SEARCH_VISIBLE = "1";
				delete process.env.GREEDY_SEARCH_HEADLESS;
				await ensureChrome();
				await cdp(["list"]);

				// Retry blocked engines in visible Chrome
				const retryTabs = [];
				let keepVisibleForHuman = false;
				let recovered = 0;
				for (let i = 0; i < recoveryCandidates.length; i++) {
					const tab = await openNewTab();
					retryTabs.push(tab);
				}
				try {
					// First visible retry: navigate to the engine page.
					// Cloudflare/Turnstile may resolve and redirect, disrupting the CDP session
					// ("Inspected target navigated or closed"). If so, the cookies are now cached
					// and a second retry on the same tab should succeed.
					const retries = await Promise.allSettled(
						recoveryCandidates.map((e, i) =>
							runExtractor(ENGINES[e], query, retryTabs[i], short, null, locale)
								.then((r) => ({ engine: e, ...r }))
								.catch((err) => ({
									engine: e,
									error: err.message,
									...(err?.envelope ? { _envelope: err.envelope } : {}),
								})),
						),
					);
					const stillBlocked = [];
					const manualVerification = [];
					for (const r of retries) {
						if (r.status === "fulfilled" && !r.value.error) {
							out[r.value.engine] = r.value;
							recovered++;
							process.stderr.write(`PROGRESS:${r.value.engine}:done\n`);
						} else if (r.status === "fulfilled") {
							out[r.value.engine] = r.value;
							stillBlocked.push(r.value.engine);
							if (isManualVerificationError(r.value.error)) {
								manualVerification.push(r.value.engine);
							}
						}
					}
					if (recovered > 0) {
						process.stderr.write(
							`[greedysearch] ✅ ${recovered}/${recoveryCandidates.length} engine(s) recovered — cookies cached for future headless runs.\n`,
						);
					} else {
						process.stderr.write(
							`[greedysearch] ⚠️ Recovery attempt did not extract an answer — ${recoveryCandidates.join(", ")} may still need manual verification or a DOM fallback.\n`,
						);
					}

					// Second retry for still-blocked engines: the first retry may have resolved
					// Cloudflare/Turnstile (navigating through the challenge), so cookies are now
					// cached and the page should load without the blocking challenge.
					if (stillBlocked.length > 0) {
						process.stderr.write(
							`[greedysearch] Second visible retry for ${stillBlocked.join(", ")} — Turnstile may have resolved on first attempt...\n`,
						);
						const secondRetries = await Promise.allSettled(
							stillBlocked.map((e) => {
								const idx = recoveryCandidates.indexOf(e);
								return runExtractor(
									ENGINES[e],
									query,
									retryTabs[idx],
									short,
									null,
									locale,
								)
									.then((r) => ({ engine: e, ...r }))
									.catch((err) => ({
										engine: e,
										error: err.message,
										...(err?.envelope ? { _envelope: err.envelope } : {}),
									}));
							}),
						);
						const secondStillBlocked = [];
						for (const r of secondRetries) {
							if (r.status === "fulfilled" && !r.value.error) {
								out[r.value.engine] = r.value;
								recovered++;
								process.stderr.write(`PROGRESS:${r.value.engine}:done\n`);
								process.stderr.write(
									`[greedysearch] ✅ ${r.value.engine} recovered on second visible retry.\n`,
								);
							} else {
								secondStillBlocked.push(r.value?.engine || "unknown");
							}
						}
						stillBlocked.length = 0;
						stillBlocked.push(...secondStillBlocked);
					}

					logVisibleRecovery({
						scope: "all",
						phase: stillBlocked.length > 0 ? "needs-human" : "success",
						engines: recoveryCandidates,
						results: Object.fromEntries(
							recoveryCandidates.map((engineName) => [
								engineName,
								{
									mode: out[engineName]?._envelope?.mode || null,
									durationMs: out[engineName]?._envelope?.durationMs || null,
									lastStage: out[engineName]?._envelope?.lastStage || null,
									error: out[engineName]?.error || null,
								},
							]),
						),
					});

					if (stillBlocked.length > 0) {
						// Split still-blocked engines by whether visible interaction can
						// possibly clear them. An account wall (blockedBy: login-required /
						// rate-limit) is non-recoverable: polling it for the challenge
						// window (5 min default) can never succeed and only stalls the run.
						const nonRecoverableStillBlocked = stillBlocked.filter((e) =>
							isNonRecoverableBlockedBy(out[e]?._envelope?.blockedBy),
						);
						const pollBlocked = stillBlocked.filter(
							(e) => !nonRecoverableStillBlocked.includes(e),
						);
						if (nonRecoverableStillBlocked.length > 0) {
							process.stderr.write(
								`[greedysearch] ${nonRecoverableStillBlocked.join(", ")} requires an account sign-in — visible challenge polling cannot clear it; keeping the error as-is.\n`,
							);
							for (const e of nonRecoverableStillBlocked) {
								process.stderr.write(`PROGRESS:${e}:error\n`);
							}
						}
						if (pollBlocked.length === 0) {
							keepVisibleForHuman = false;
						}
						for (const blockedEngine of pollBlocked) {
							process.stderr.write(`PROGRESS:${blockedEngine}:needs-human\n`);
						}
						if (pollBlocked.length === 0) {
							// Nothing to poll — switch back to headless in finally.
						} else {

						// Poll for the user to solve any remaining challenges in
						// visible Chrome. If a per-engine challenge clears, retry
						// that engine's extractor on the cleared tab. Fall back to
						// the existing _needsHumanVerification envelope only if the
						// polling budget is exhausted.
						const allPollResults = await Promise.all(
							pollBlocked.map(async (blockedEngine) => {
								const tab = retryTabs[recoveryCandidates.indexOf(blockedEngine)];
								const result = await waitForChallengeCleared({
									tab,
									engine: blockedEngine,
								}).catch((pollErr) => ({
									cleared: false,
									reason: pollErr.message || String(pollErr),
								}));
								return { engine: blockedEngine, tab, ...result };
							}),
						);
						const clearedEngines = allPollResults.filter((p) => p.cleared);
						if (clearedEngines.length > 0) {
							process.stderr.write(
								`[greedysearch] 🔄 Auto-resuming ${clearedEngines.map((p) => p.engine).join(", ")} on cleared tabs...\n`,
							);
							await Promise.allSettled(
								clearedEngines.map(async (p) => {
									const script = ENGINES[p.engine];
									try {
										const result = await runExtractor(
											script,
											query,
											p.tab,
											short,
											null,
											locale,
										);
										out[p.engine] = result;
										process.stderr.write(`PROGRESS:${p.engine}:done\n`);
										return result;
									} catch (resumeErr) {
										process.stderr.write(
											`[greedysearch] ⚠️  Resume extraction failed for ${p.engine}: ${resumeErr.message}\n`,
										);
									}
								}),
							);
						}
						const stillStillBlocked = pollBlocked.filter(
							(e) => !clearedEngines.find((p) => p.engine === e),
						);
						if (stillStillBlocked.length === 0) {
							// All blocked engines cleared and resumed successfully
							keepVisibleForHuman = false;
						} else {
							keepVisibleForHuman = true;
							out._needsHumanVerification = {
								engines: stillStillBlocked,
								message:
									"Visible Chrome is open with the engine page loaded. Solve the Turnstile checkbox or other challenge in the visible window to store cookies. Cookies persist for future runs.",
							};
							process.stderr.write(
								`[greedysearch] 🔓 ${stillStillBlocked.join(", ")} still blocked — keeping visible Chrome open (NOT minimized — it needs your interaction). Solve the challenge in the window to store cookies, then rerun.\n`,
							);
							// Visible Chrome stays open so the user can interact with any
							// Turnstile/Cloudflare challenge. Once solved, cookies are stored
							// in the shared profile and future headless runs will reuse them.
						}
						}
					}
				} finally {
					// keepVisibleForHuman → leave the visible window in the foreground:
					// the envelope says "Visible Chrome is open" and the user must solve
					// a challenge in it, so minimizing it (the old behavior) hid the very
					// thing the message asked them to interact with. Otherwise switch
					// back to headless for synthesis + source fetch.
					// killHeadlessChrome() sends Browser.close first so Chrome flushes
					// its cookie database before the force-kill — cookies are preserved.
					if (!keepVisibleForHuman) {
						await closeTabs(retryTabs);
						process.stderr.write(
							"[greedysearch] Switching back to headless Chrome...\n",
						);
						await killHeadlessChrome();
						delete process.env.GREEDY_SEARCH_VISIBLE;
						process.env.GREEDY_SEARCH_HEADLESS = "1";
						await ensureChrome();
						await cdp(["list"]);
					}
				}

				// Clear engineTabs — finally{} closeTabs handles empty arrays gracefully
				engineTabs.length = 0;
			}

			for (const engineName of ALL_ENGINES) {
				if (!out[engineName]?.error) continue;
				if (recoveryCandidates.includes(engineName)) {
					if (process.env.GREEDY_SEARCH_VISIBLE === "1") {
						process.stderr.write(
							`PROGRESS:${engineName}:${isManualVerificationError(out[engineName].error) ? "needs-human" : "error"}\n`,
						);
					}
					continue;
				}
				process.stderr.write(`PROGRESS:${engineName}:error\n`);
			}

			// Build a canonical source registry across all engines
			out._sources = buildSourceRegistry(out, query);

			// Source fetching: default for all "all" searches
			// Fetch all sources in a single batch (concurrency = source count).
			if (shouldFetchSources && out._sources.length > 0) {
				process.stderr.write("PROGRESS:source-fetch:start\n");
				const fetchedSources = await fetchMultipleSources(out._sources, 5, 8000);

				out._sources = mergeFetchDataIntoSources(out._sources, fetchedSources);
				out._fetchedSources = writeSourcesToFiles(fetchedSources);
				process.stderr.write("PROGRESS:source-fetch:done\n");
			}

			// Optional engine-agnostic synthesis for multi-engine searches.
			// Open the synthesizer tab HERE (after source fetch) instead of
			// pre-opening before source fetch. Pre-opening was fragile: Chrome could
			// be killed during visible recovery or idle-timeout between source fetch
			// and synthesis, leaving a stale tab ID that causes "No target matching prefix".
			if (shouldSynthesize) {
				process.stderr.write("PROGRESS:synthesis:start\n");
				process.stderr.write(
					`[greedysearch] Synthesizing results with ${synthesizer}...\n`,
				);
				let synthesisTab = null;
				try {
					synthesisTab = await openNewTab(getSynthesisStartUrl(synthesizer));
					const synthesis = await synthesizeResults(query, out, {
						grounded: groundedSynthesis,
						tabPrefix: synthesisTab,
						visible: process.env.GREEDY_SEARCH_VISIBLE === "1",
						synthesizer,
					});
					out._synthesis = {
						...synthesis,
						synthesized: true,
					};
					process.stderr.write("PROGRESS:synthesis:done\n");
				} catch (e) {
					process.stderr.write(`[greedysearch] Synthesis failed: ${e.message}\n`);
					out._synthesis = {
						error: e.message,
						synthesized: false,
						synthesizedBy: synthesizer,
					};
				} finally {
					if (synthesisTab) await closeTab(synthesisTab);
				}
			}

			if (fetchSource) {
				const top = pickTopSource(out);
				if (top) out._topSource = await fetchTopSource(top.canonicalUrl || top.url);
			}

			// Include confidence metrics for grounded multi-engine searches.
			if (!legacyFast) out._confidence = buildConfidence(out);

			writeOutput(out, outFile, {
				inline,
				synthesize: shouldSynthesize,
				query,
			});
			return;
		} finally {
			await closeTabs(engineTabs);
		}
	}

	// Single engine
	const script = ENGINES[engine];
	if (!script) {
		process.stderr.write(
			`Unknown engine: "${engine}"\nAvailable: ${Object.keys(ENGINES).join(", ")}\n`,
		);
		process.exit(1);
	}

	try {
		const result = await runExtractor(
			script,
			normalizeQuery(query),
			null,
			short,
			null,
			locale,
		);
		if (fetchSource && result.sources?.length > 0) {
			result.topSource = await fetchTopSource(result.sources[0].url);
		}
		writeOutput(result, outFile, { inline, synthesize: false, query });
	} catch (e) {
		const recoveryEngine = script.includes("perplexity")
			? "perplexity"
			: script.includes("chatgpt")
				? "chatgpt"
				: script.includes("semantic-scholar")
					? "semantic-scholar"
					: null;
		const canRetryVisible =
			recoveryEngine &&
			process.env.GREEDY_SEARCH_VISIBLE !== "1" &&
			isHeadlessBlockedResult(e);

		if (canRetryVisible) {
			logVisibleRecovery({
				scope: "single",
				phase: "start",
				engines: [recoveryEngine],
				reasons: {
					[recoveryEngine]: {
						error: e.message || null,
						envelope: e.envelope || null,
						lastStage: e.lastStage || null,
					},
				},
			});
			process.stderr.write(
				`[greedysearch] 🔓 ${recoveryEngine} blocked in headless — retrying visible to establish cookies...\n`,
			);
			await killHeadlessChrome();
			process.env.GREEDY_SEARCH_VISIBLE = "1";
			delete process.env.GREEDY_SEARCH_HEADLESS;
			await ensureChrome();
			await cdp(["list"]);

			const retryTab = await openNewTab();
			let keepVisibleForHuman = false;
			try {
				const result = await runExtractor(
					script,
					query,
					retryTab,
					short,
					null,
					locale,
				);
				logVisibleRecovery({
					scope: "single",
					phase: "success",
					engines: [recoveryEngine],
					result: {
						engine: recoveryEngine,
						mode: result._envelope?.mode || null,
						durationMs: result._envelope?.durationMs || null,
						lastStage: result._envelope?.lastStage || null,
					},
				});
				if (fetchSource && result.sources?.length > 0) {
					result.topSource = await fetchTopSource(result.sources[0].url);
				}
				writeOutput(result, outFile, { inline, synthesize: false, query });
				return;
			} catch (retryErr) {
				logVisibleRecovery({
					scope: "single",
					phase: "needs-human",
					engines: [recoveryEngine],
					result: {
						engine: recoveryEngine,
						error: retryErr.message || String(retryErr),
						envelope: retryErr.envelope || null,
					},
				});
				// Any visible retry failure: poll for the user to solve the challenge in
				// visible Chrome. If the page transitions past the challenge (cookies
				// cleared, chat UI rendered, Turnstile iframe gone), automatically retry
				// the extractor so the user does not need to rerun manually. Fall back
				// to the existing _needsHumanVerification envelope only if the polling
				// budget is exhausted.
				const pollResult = await waitForChallengeCleared({
					tab: retryTab,
					engine: recoveryEngine,
				}).catch((pollErr) => ({
					cleared: false,
					reason: pollErr.message || String(pollErr),
				}));

				if (pollResult.cleared) {
					process.stderr.write(
						`[greedysearch] 🔄 Auto-resuming ${recoveryEngine} extraction on the now-cleared tab...\n`,
					);
					try {
						const result = await runExtractor(
							script,
							query,
							retryTab,
							short,
							null,
							locale,
						);
						logVisibleRecovery({
							scope: "single",
							phase: "success-after-poll",
							engines: [recoveryEngine],
							result: {
								engine: recoveryEngine,
								mode: result._envelope?.mode || null,
								durationMs: result._envelope?.durationMs || null,
								lastStage: result._envelope?.lastStage || null,
							},
						});
						if (fetchSource && result.sources?.length > 0) {
							result.topSource = await fetchTopSource(result.sources[0].url);
						}
						writeOutput(result, outFile, { inline, synthesize: false, query });
						return;
					} catch (resumeErr) {
						process.stderr.write(
							`[greedysearch] ⚠️  Resume extraction failed: ${resumeErr.message}\n`,
						);
						// Fall through to needs-human with the resume error context
					}
				}

				// Polling timed out (or resume extraction failed) — keep Chrome open so the
				// user can solve Turnstile. Once solved, cookies are stored in the shared
				// profile for future headless runs.
				keepVisibleForHuman = true;
				writeOutput(
					{
						query,
						error: retryErr.message,
						_needsHumanVerification: {
							engines: [recoveryEngine],
							message:
								"Visible Chrome is open with the engine page loaded. Solve the Turnstile checkbox or other challenge to store cookies. Cookies persist for future runs.",
						},
					},
					outFile,
					{ inline, synthesize: false, query },
				);
				return;
			} finally {
				if (!keepVisibleForHuman) {
					await closeTab(retryTab);
					await killHeadlessChrome();
					delete process.env.GREEDY_SEARCH_VISIBLE;
					process.env.GREEDY_SEARCH_HEADLESS = "1";
				}
				// keepVisibleForHuman → leave the visible window in the foreground
				// (see the all-mode path: minimizing hid the challenge the user was
				// asked to solve).
			}
		}

		// runExtractor builds the Error message from the child's stderr, which was
		// already forwarded line-by-line above (including the extractor's own
		// `Error: …` line). Re-printing `Error: ${message}` doubled the prefix
		// ("Error: Error: …") on single-engine failures.
		const message = String(e?.message ?? e);
		const childStderrForwarded = process.env.GREEDY_SEARCH_CHILD_STDERR !== "0";
		const alreadyLogged =
			childStderrForwarded && /(^|\n)Error: /.test(message);
		if (!alreadyLogged) process.stderr.write(`Error: ${message}\n`);
		process.exit(1);
	}
}

function pickTopSource(out) {
	if (Array.isArray(out._sources) && out._sources.length > 0)
		return out._sources[0];
	for (const engine of ["perplexity", "google"]) {
		const r = out[engine];
		if (r?.sources?.length > 0) return r.sources[0];
	}
	return null;
}

/**
 * Minimize Chrome window via CDP after search completes.
 * Called at the end of search to keep the window minimized in the normal
 * (no-human-needed) path. Deliberately NOT called on the needs-human path —
 * there the user must interact with the window, so it stays foregrounded.
 * Skipped in headless mode (no window to minimize).
 */
async function minimizeChrome() {
	// In headless mode (default), there's no window to minimize
	if (process.env.GREEDY_SEARCH_HEADLESS === "1") return;
	await minimizeViaCDP(9222);
}

main().finally(async () => {
	// Touch activity timestamp for headless idle timeout
	touchActivity();
	// Ensure window is minimized after search completes (best-effort, non-blocking)
	minimizeChrome().catch(() => {});
});
