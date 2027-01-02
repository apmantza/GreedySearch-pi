// src/search/ask-engines.mjs — Asks one or more engines at the same time, each in a tab of its own

import { ENGINES } from "../engines.mjs";
import { closeTabs, openNewTab } from "./chrome.mjs";
import { runExtractor } from "./run-extractor.mjs";
import { retryInWindow } from "./visible-retry.mjs";

const progress = (engine, status) =>
	process.stderr.write(`PROGRESS:${engine}:${status}\n`);

/**
 * @param {string[]} engines - their names in src/engines.mjs
 * @param {string} query
 * @param {{ short?: boolean, locale?: string, fast?: boolean }} [options]
 * @returns {Promise<{ results: Record<string, object>, needsHuman: string[] }>} each engine's answer, or its `error`.
 *   Chrome is left open in a window for those in `needsHuman`.
 */
export async function askEngines(
	engines,
	query,
	{ short = false, locale, fast = false } = {},
) {
	const ask = async (engine, tab, limits) => {
		try {
			const answer = await runExtractor(engine, query, {
				tab,
				short,
				locale,
				...limits,
			});
			progress(engine, "done");
			return { engine, ...answer };
		} catch (error) {
			// The extractor says why it failed on stderr, but not when it is stopped at its time limit.
			if (!/(^|\n)Error: /.test(error.message))
				process.stderr.write(`[greedysearch] ${engine}: ${error.message}\n`);
			return {
				error: error.message,
				// What blocked it: see recovery.mjs.
				...(error.envelope ? { _envelope: error.envelope } : {}),
			};
		}
	};

	const tabs = await Promise.all(
		engines.map((engine) => openNewTab(ENGINES[engine].url)),
	);
	let answers;
	try {
		answers = await Promise.all(
			engines.map((engine, i) =>
				ask(
					engine,
					tabs[i],
					fast ? { timeLimitMs: ENGINES[engine].fastTimeLimitMs } : {},
				),
			),
		);
	} finally {
		await closeTabs(tabs);
	}

	const results = Object.fromEntries(
		engines.map((engine, i) => [engine, answers[i]]),
	);
	const retried = await retryInWindow(results, ask, progress);
	Object.assign(results, retried.results);
	for (const engine of engines)
		if (results[engine].error && !retried.needsHuman.includes(engine))
			progress(engine, "error");
	return { results, needsHuman: retried.needsHuman };
}
