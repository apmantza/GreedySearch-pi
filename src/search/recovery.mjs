// src/search/recovery.mjs — Which failures are worth another try in a window (visible-retry.mjs)

import { ENGINE_NAMES, ENGINES } from "../engines.mjs";

/** An engine that wants an account, or has had enough questions. No window changes that. */
const ACCOUNT_WALLS = new Set(["rate-limit", "login-required"]);

// For failures that don't say what blocked them, such as one stopped at its time limit.
const BLOCKED_PATTERN =
	/timed out|timeout|verification|captcha|cloudflare|turnstile|input not found|ask-input|copy button hidden/i;

/** @param {{ _envelope?: { blockedBy?: string } }} result */
export function isAccountWall(result) {
	return ACCOUNT_WALLS.has(result._envelope?.blockedBy);
}

/**
 * The engines that a challenge or a page that never came up has stopped, if they are ones to ask again.
 * @param {Record<string, { error?: string, _envelope?: object }>} results - by engine
 */
export function findBlockedEngines(results) {
	return ENGINE_NAMES.filter((engine) => {
		const result = results[engine];
		if (!ENGINES[engine].retryVisible || !result || isAccountWall(result))
			return false;
		const { blockedBy, verificationResult } = result._envelope ?? {};
		return (
			Boolean(blockedBy) ||
			verificationResult === "needs-human" ||
			BLOCKED_PATTERN.test(result.error ?? "")
		);
	});
}
