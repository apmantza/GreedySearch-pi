// src/engines.mjs — Everyone GreedySearch can ask, in the order they are asked.
//
// To add an engine, write its extractor in extractors/ and give it a row here.
// The tool's parameters and results, the CLI, the time limits, visible retries
// and progress lines all come from this table.
//
// This module imports nothing and does nothing when loaded, because the tool's
// contract uses it inside the host's process.

/**
 * @typedef {Object} Engine
 * @property {string} label - its name for people
 * @property {string[]} aliases - other names it can be asked by; --help shows the first
 * @property {string} extractor - its file in extractors/
 * @property {string} url - the page its tab opens with
 * @property {number} timeLimitMs - when its extractor is stopped
 * @property {number} fastTimeLimitMs - the same with --fast
 * @property {boolean} [inCouncil] - asked by "all", unless ~/.pi/greedyconfig says otherwise
 * @property {boolean} [retryVisible] - asked again in a visible Chrome when it is blocked in a headless one
 * @property {boolean} [canSynthesize] - can combine the answers
 * @property {boolean} [citesSources] - always gives its sources, so an answer without them means that its page changed
 * @property {boolean} [opensBlank] - its tab starts empty, so that the stealth script is in place before the page is
 */

/** @type {Record<string, Engine>} */
export const ENGINES = {
	perplexity: {
		label: "Perplexity",
		aliases: ["p"],
		extractor: "perplexity.mjs",
		url: "https://www.perplexity.ai/",
		timeLimitMs: 70_000,
		fastTimeLimitMs: 35_000,
		inCouncil: true,
		retryVisible: true,
		citesSources: true,
		opensBlank: true,
	},
	// No visible retry, by the maintainer's choice (issue #9).
	google: {
		label: "Google AI",
		aliases: ["g"],
		extractor: "google-ai.mjs",
		url: "https://www.google.com/",
		timeLimitMs: 70_000,
		fastTimeLimitMs: 35_000,
		inCouncil: true,
		citesSources: true,
	},
	// A long answer can take about 40s to write, after about 10s to open the page and ask.
	chatgpt: {
		label: "ChatGPT",
		aliases: ["gpt"],
		extractor: "chatgpt.mjs",
		url: "https://chatgpt.com/",
		timeLimitMs: 90_000,
		fastTimeLimitMs: 90_000,
		inCouncil: true,
		retryVisible: true,
		canSynthesize: true,
	},
	gemini: {
		label: "Gemini",
		aliases: ["gem"],
		extractor: "gemini.mjs",
		url: "https://gemini.google.com/app",
		timeLimitMs: 70_000,
		fastTimeLimitMs: 35_000,
		inCouncil: true,
		canSynthesize: true,
	},
	// No AI: it finds papers.
	"semantic-scholar": {
		label: "Semantic Scholar",
		aliases: ["s2", "semanticscholar"],
		extractor: "semantic-scholar.mjs",
		url: "https://www.semanticscholar.org/",
		timeLimitMs: 70_000,
		fastTimeLimitMs: 35_000,
		retryVisible: true,
		citesSources: true,
	},
};

export const ENGINE_NAMES = Object.keys(ENGINES);

/** Who "all" asks by default. */
export const COUNCIL = ENGINE_NAMES.filter((name) => ENGINES[name].inCouncil);

/** Who can combine the answers. */
export const SYNTHESIZERS = ENGINE_NAMES.filter(
	(name) => ENGINES[name].canSynthesize,
);

/**
 * The engine with this name or alias, by the name it has in ENGINES.
 * @param {string} word
 * @returns {string|undefined}
 */
export function findEngine(word) {
	const wanted = String(word).toLowerCase();
	return ENGINE_NAMES.find(
		(name) => name === wanted || ENGINES[name].aliases.includes(wanted),
	);
}
