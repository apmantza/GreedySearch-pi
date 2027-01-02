// src/search/council.mjs — Asks everybody, and brings their answers together

import { askEngines } from "./ask-engines.mjs";
import { ALL_ENGINES } from "./constants.mjs";
import { fetchMultipleSources, fetchTopSource } from "./fetch-source.mjs";
import { writeSourcesToFiles } from "./file-sources.mjs";
import { normalizeQuery } from "./query.mjs";
import { buildSourceRegistry, mergeFetchDataIntoSources } from "./sources.mjs";
import { buildConfidence } from "./synthesis.mjs";
import { synthesizeResults } from "./synthesis-runner.mjs";

const SOURCES_TO_FETCH = 5;
const MAX_SOURCE_CHARS = 8000;

/** A combined answer, or why there is none: the separate answers are still worth having. */
async function combineAnswers(query, out, { synthesizer, grounded }) {
	process.stderr.write("PROGRESS:synthesis:start\n");
	try {
		const synthesis = await synthesizeResults(query, out, {
			grounded,
			synthesizer,
		});
		process.stderr.write("PROGRESS:synthesis:done\n");
		return { ...synthesis, synthesized: true };
	} catch (error) {
		process.stderr.write(`[greedysearch] Synthesis failed: ${error.message}\n`);
		return {
			error: error.message,
			synthesized: false,
			synthesizedBy: synthesizer,
		};
	}
}

/**
 * @param {string} query
 * @param {object} options - short, locale, fast, synthesize, grounded, synthesizer and topSource (see args.mjs)
 * @returns {Promise<object>} each engine's result by its name, and what was made of them under names with a "_"
 */
export async function askCouncil(query, options) {
	const { results: out, needsHuman } = await askEngines(
		ALL_ENGINES,
		normalizeQuery(query),
		options,
	);
	if (needsHuman.length)
		out._needsHumanVerification = needsHumanVerification(needsHuman);

	out._sources = buildSourceRegistry(out, query);
	if (!options.fast && out._sources.length > 0) {
		process.stderr.write("PROGRESS:source-fetch:start\n");
		const fetched = await fetchMultipleSources(
			out._sources,
			SOURCES_TO_FETCH,
			MAX_SOURCE_CHARS,
		);
		out._sources = mergeFetchDataIntoSources(out._sources, fetched);
		out._fetchedSources = writeSourcesToFiles(fetched);
		process.stderr.write("PROGRESS:source-fetch:done\n");
	}
	if (options.synthesize)
		out._synthesis = await combineAnswers(query, out, options);
	const top = options.topSource && out._sources[0];
	if (top) out._topSource = await fetchTopSource(top.canonicalUrl || top.url);
	if (!options.fast) out._confidence = buildConfidence(out);
	return out;
}

/** What to do about the window that askEngines left open. */
export function needsHumanVerification(engines) {
	return {
		engines,
		message:
			"Visible Chrome is open with the engine page loaded. Solve the Turnstile checkbox or other challenge in the visible window to store cookies. Cookies persist for future runs.",
	};
}
