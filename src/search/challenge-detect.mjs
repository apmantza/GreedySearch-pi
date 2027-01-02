// src/search/challenge-detect.mjs — Waits until somebody has solved the challenge on a page

import { cdp } from "./chrome.mjs";

// Time for a person to solve it.
const WAIT_MS =
	Number.parseInt(process.env.GREEDY_SEARCH_CHALLENGE_WAIT_MS || "", 10) ||
	120_000;
const LOOK_EVERY_MS = 3000;

/**
 * JavaScript for the page: whether it has no Cloudflare challenge. A challenge page defines `_cf_chl_opt`, and a
 * checkbox keeps its answer in a hidden field that is empty until it is solved. Cloudflare's cookies don't help: they
 * are httpOnly, so the page can't see them.
 */
export const NO_CHALLENGE = `document.readyState !== "loading" && typeof _cf_chl_opt === "undefined" &&
	![...document.querySelectorAll('input[name="cf-turnstile-response"]')].some((answer) => !answer.value)`;

/**
 * @param {string} tab
 * @param {{ waitMs?: number, atMostMs?: number, lookEveryMs?: number }} [options] - it waits for the shorter of the first two
 * @returns {Promise<boolean>} whether it was solved in time
 */
export async function waitForChallengeCleared(
	tab,
	{
		waitMs = WAIT_MS,
		atMostMs = waitMs,
		lookEveryMs = LOOK_EVERY_MS,
	} = {},
) {
	const deadline = Date.now() + Math.min(waitMs, atMostMs);
	do {
		await new Promise((resolve) => setTimeout(resolve, lookEveryMs));
		// It fails while the page navigates.
		if ((await cdp(["eval", tab, NO_CHALLENGE]).catch(() => "")) === "true")
			return true;
	} while (Date.now() < deadline);
	return false;
}
