// src/search/synthesis-runner.mjs — Engine-agnostic synthesis via CDP extractors
//
// The all-search synthesis layer builds a neutral prompt and can route it to a
// configured browser engine. Gemini remains the default synthesizer; ChatGPT is
// supported for users who opt in via ~/.pi/greedyconfig or --synthesizer.

import { ENGINES, findEngine, SYNTHESIZERS } from "../engines.mjs";
import { closeTab, ensureChrome, openNewTab } from "./chrome.mjs";
import { parseStructuredJson } from "./model-json.mjs";
import { runExtractor } from "./run-extractor.mjs";
import {
	buildSynthesisPrompt,
	getEngineSummaryKeys,
	normalizeSynthesisPayload,
} from "./synthesis.mjs";
import { buildSourceRegistry } from "./sources.mjs";

/** Its name in src/engines.mjs, whichever way it is written. */
export function normalizeSynthesizer(synthesizer = "gemini") {
	return findEngine(synthesizer || "gemini") ?? String(synthesizer);
}

/** Asks it in a tab of its own, in whichever mode this search runs Chrome. */
export async function runSynthesisPrompt(
	synthesizer,
	prompt,
	{ timeoutMs = 180_000 } = {},
) {
	const engine = normalizeSynthesizer(synthesizer);
	if (!SYNTHESIZERS.includes(engine)) {
		throw new Error(
			`Unsupported synthesizer "${synthesizer}". Supported: ${SYNTHESIZERS.join(", ")}`,
		);
	}
	// A search of a research run may have left it in another mode, or it was idle for too long.
	await ensureChrome();
	const tab = await openNewTab(ENGINES[engine].url);
	try {
		return await runExtractor(engine, prompt, { tab, timeLimitMs: timeoutMs });
	} finally {
		await closeTab(tab);
	}
}

/** What research asks: how to search, what the sources say, and the report. */
export const runGeminiPrompt = (prompt, options) =>
	runSynthesisPrompt("gemini", prompt, options);

export async function synthesizeResults(
	query,
	results,
	{ grounded = false, synthesizer = "gemini" } = {},
) {
	const normalizedSynthesizer = normalizeSynthesizer(synthesizer);
	const sources = Array.isArray(results._sources)
		? results._sources
		: buildSourceRegistry(results);
	const prompt = buildSynthesisPrompt(query, results, sources, { grounded });

	const raw = await runSynthesisPrompt(normalizedSynthesizer, prompt);
	let structured = parseStructuredJson(raw.answer || "");

	// Detect if the synthesizer echoed back the engine summaries instead of a
	// synthesis. This can happen when it can't synthesize and mirrors prompt JSON.
	const SYNTHESIS_FIELDS = [
		"answer",
		"agreement",
		"claims",
		"differences",
		"caveats",
	];
	const hasSynthesisFields =
		structured && SYNTHESIS_FIELDS.some((f) => f in structured);
	const hasEngineKeys =
		structured && getEngineSummaryKeys(results).some((e) => e in structured);
	if (hasEngineKeys && !hasSynthesisFields) {
		structured = null; // Treat as parse failure — synthesizer echoed input
	}

	return {
		...normalizeSynthesisPayload(structured, sources, raw.answer || ""),
		rawAnswer: raw.answer || "",
		synthesizedBy: normalizedSynthesizer,
		synthesizerSources: raw.sources || [],
		// Backward-compatible field for existing consumers.
		geminiSources: normalizedSynthesizer === "gemini" ? raw.sources || [] : [],
	};
}
