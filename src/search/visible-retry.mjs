// src/search/visible-retry.mjs — Asks blocked engines again in a window
//
// Cloudflare challenges a headless Chrome more often, and in a window a person can solve what it asks. The cookies
// stay in the profile, so the next headless searches pass.

import { appendFileSync } from "node:fs";
import {
	KEEP_FOR_ANSWER_MS,
	SHORTEST_TRY_MS,
	timeForAnotherTry,
	timeLeftMs,
} from "../time-limit.mjs";
import { waitForChallengeCleared } from "./challenge-detect.mjs";
import { closeTabs, ensureChrome, killChrome, openNewTab } from "./chrome.mjs";
import { VISIBLE_RECOVERY_LOG } from "./constants.mjs";
import { findBlockedEngines, isAccountWall } from "./recovery.mjs";

const say = (text) => process.stderr.write(`[greedysearch] ${text}\n`);

/** For bug reports (docs/troubleshooting.md). Never holds the query. */
function record(phase, engines, results) {
	try {
		const why = engines.map((engine) => [
			engine,
			{
				error: results[engine].error ?? null,
				envelope: results[engine]._envelope ?? null,
			},
		]);
		appendFileSync(
			VISIBLE_RECOVERY_LOG,
			`${JSON.stringify({ at: new Date().toISOString(), phase, engines, results: Object.fromEntries(why) })}\n`,
			"utf8",
		);
	} catch {
		// A search doesn't fail because its log did.
	}
}

/** Stopped here because, within a research run, ensureChrome takes the Chrome that runs as it is. */
async function useWindow(visible) {
	delete process.env.GREEDY_SEARCH_VISIBLE;
	delete process.env.GREEDY_SEARCH_HEADLESS;
	process.env[visible ? "GREEDY_SEARCH_VISIBLE" : "GREEDY_SEARCH_HEADLESS"] =
		"1";
	await killChrome();
	await ensureChrome();
}

/**
 * Gives nothing new when no engine is blocked, when this search had a window from the start, when none can open, or
 * when there is no time. What it does ends in time for the other engines' answers.
 *
 * @param {Record<string, object>} failed - results by engine; those without a block are left alone
 * @param {(engine: string, tab: string, limits: object) => Promise<object>} ask - gives an answer or `{ error, _envelope }`
 * @param {(engine: string, status: string) => void} progress
 * @returns {Promise<{ results: Record<string, object>, needsHuman: string[] }>} the new results. Chrome is headless
 *   again, unless `needsHuman` names somebody: then the window stays, with their pages.
 */
export async function retryInWindow(failed, ask, progress) {
	const engines = findBlockedEngines(failed);
	if (!engines.length || process.env.GREEDY_SEARCH_VISIBLE === "1")
		return { results: {}, needsHuman: [] };
	if (!timeForAnotherTry()) {
		say(`${engines.join(", ")} blocked in headless Chrome, and no time is left to try again in a window.`);
		return { results: {}, needsHuman: [] };
	}

	record("start", engines, failed);
	say(`🔓 ${engines.join(", ")} blocked in headless Chrome: trying again in a window...`);
	try {
		await useWindow(true);
	} catch (error) {
		// As on a server without a screen.
		say(`No window could open (${error.message}).`);
		await useWindow(false);
		return { results: {}, needsHuman: [] };
	}

	const tabs = {};
	const results = {};
	const askAgain = (names) =>
		Promise.all(
			names.map(async (engine) => {
				results[engine] = await ask(engine, tabs[engine], {
					keepMs: KEEP_FOR_ANSWER_MS,
				});
			}),
		);
	let needsHuman = [];
	try {
		for (const engine of engines) tabs[engine] = await openNewTab();
		await askAgain(engines);
		// Passing a challenge can navigate the page away under the first try, which then fails with any kind of
		// error. The second finds the cookies it left. Only a sign-in or a used-up allowance stays as it is.
		if (timeForAnotherTry())
			await askAgain(
				engines.filter(
					(engine) => results[engine].error && !isAccountWall(results[engine]),
				),
			);

		const blocked = findBlockedEngines(results);
		if (blocked.length) {
			for (const engine of blocked) progress(engine, "needs-human");
			if (timeForAnotherTry()) {
				say(`🔓 ${blocked.join(", ")} still blocked. Solve the challenge in the Chrome window, and the search goes on.`);
				const atMostMs = timeLeftMs() - KEEP_FOR_ANSWER_MS - SHORTEST_TRY_MS;
				const solved = await Promise.all(
					blocked.map((engine) =>
						waitForChallengeCleared(tabs[engine], { atMostMs }),
					),
				);
				await askAgain(blocked.filter((_, i) => solved[i]));
			}
			needsHuman = findBlockedEngines(results);
		}
		record(needsHuman.length ? "needs-human" : "done", engines, results);
	} finally {
		if (!needsHuman.length) {
			await closeTabs(Object.values(tabs));
			await useWindow(false);
		}
	}
	return { results, needsHuman };
}
