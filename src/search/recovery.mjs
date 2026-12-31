// src/search/recovery.mjs — Headless-block detection and visible recovery policy

// Only these engines use automatic headless → visible recovery. Google is
// intentionally excluded for now; see issue #9 discussion / maintainer choice.
export const HEADLESS_RECOVERY_ENGINES = [
	"perplexity",
	"chatgpt",
	"semantic-scholar",
];

// blockedBy values that indicate visible-mode cookies CANNOT bypass the block.
// These still match the "headless blocked" shape but should NOT trigger
// visible recovery — the block is account-level (rate limit, ban, sign-in
// wall) or structural (page redesign), not session-level.
const NON_RECOVERABLE_BLOCKED_BY = new Set([
	"rate-limit",
	// Account-level walls (Perplexity signup wall, chatgpt signed-in
	// flows): no session exists to fall back to, so visible-mode cookies
	// cannot help. The extractor classifies these via its envelope so no
	// visible retry burns a minute on an unwinnable block.
	"login-required",
]);

const HEADLESS_BLOCKED_PATTERN =
	/timed out|timeout|verification|captcha|cloudflare|turnstile|input not found|ask-input|copy button hidden/i;

const MANUAL_VERIFICATION_PATTERN =
	/needs-human|verification required|please solve|captcha|cloudflare|turnstile|could not be completed automatically|manual intervention/i;

// A plain-string error (no envelope) naming an account-level wall still
// means visible recovery cannot help: visible retries may have churned a
// shared Chrome mid-fan-out when these errors arrived as strings after a
// daemon loss (2026-12). The legacy fallback pattern above therefore
// excludes the sign-in/login spellings that this pattern also excludes.

export function isHeadlessBlockedError(error) {
	return HEADLESS_BLOCKED_PATTERN.test(String(error || ""));
}

export function isManualVerificationError(error) {
	return MANUAL_VERIFICATION_PATTERN.test(String(error || ""));
}

/**
 * Check if a blockedBy value is non-recoverable (visible retry won't help).
 */
export function isNonRecoverableBlockedBy(blockedBy) {
	return NON_RECOVERABLE_BLOCKED_BY.has(blockedBy);
}

export function findHeadlessBlockedEngines(resultsByEngine) {
	return HEADLESS_RECOVERY_ENGINES.filter((engine) => {
		const result = resultsByEngine?.[engine];
		if (!result) return false;
		// Data-driven: check envelope first (zero regex cost)
		const blockedBy = result._envelope?.blockedBy;
		if (blockedBy) {
			// Skip non-recoverable blocks (rate-limit, ban, etc.)
			if (NON_RECOVERABLE_BLOCKED_BY.has(blockedBy)) return false;
			return true;
		}
		if (result._envelope?.verificationResult === "needs-human") return true;
		// Fallback: legacy string matching for errors passed as plain strings
		const error = result.error;
		return error && isHeadlessBlockedError(error);
	});
}

/**
 * Check if an extractor Error carries a structured envelope indicating
 * headless blocking. Used in single-engine recovery paths where the Error
 * object is caught directly rather than parsed from a result record.
 */
export function isHeadlessBlockedResult(error) {
	if (!error) return false;
	const env = error.envelope;
	if (env?.blockedBy) {
		// Skip non-recoverable blocks (rate-limit, ban, etc.)
		if (NON_RECOVERABLE_BLOCKED_BY.has(env.blockedBy)) return false;
		return true;
	}
	if (env?.verificationResult === "needs-human") return true;
	return isHeadlessBlockedError(error.message);
}
