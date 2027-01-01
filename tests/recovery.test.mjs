// Which failures of a headless search are tried again in a visible window.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
	findHeadlessBlockedEngines,
	isHeadlessBlockedError,
	isManualVerificationError,
} from "../src/search/recovery.mjs";

const PERPLEXITY_BLOCKED =
	"Perplexity input not found — page may be blocked or in unexpected state";
const SCHOLAR_VERIFY =
	"Semantic Scholar verification required — please solve it manually in the browser window";

for (const [name, error, blocked] of [
	['cfPattern: legacy pattern: "input not found"', "input not found", true],
	['cfPattern: extended: "input not found" in sentence', "ChatGPT input not found", true],
	['cfPattern: legacy pattern: "VERIFICATION REQUIRED"', "VERIFICATION REQUIRED", true],
	['cfPattern: extended: "verification" in sentence', "verification failed", true],
	[
		"cfPattern: new: CF closed-shadow-dom block triggers visible retry",
		"Cloudflare Turnstile challenge detected in closed shadow DOM",
		true,
	],
	["cfPattern: new: per-engine 'verification required' triggers visible retry", SCHOLAR_VERIFY, true],
	["cfPattern: new: timeout triggers visible retry", "Network timeout after 30000ms", true],
	["cfPattern: new: 'input not found' triggers visible retry", PERPLEXITY_BLOCKED, true],
	["cfPattern: empty string", "", false],
	['pplxPattern: legacy: "ask-input"', "ask-input selector not found", true],
	["pplxPattern: new: 'input not found' triggers for perplexity", PERPLEXITY_BLOCKED, true],
	["pplxPattern: timeout triggers visible retry", "Perplexity timeout", true],
	[
		"pplxPattern: new: 'clipboard' substring no longer triggers (was too broad — fired on routine DOM-fallback failures)",
		"Clipboard interceptor returned empty text",
		false,
	],
])
	test(name, () => assert.equal(isHeadlessBlockedError(error), blocked));

// These leave the visible Chrome open, for the user to solve.
for (const [name, error, manual] of [
	[
		"perplexity manual verification",
		"Perplexity verification required — please solve it manually in the browser window",
		true,
	],
	["recovery engine manual verification", SCHOLAR_VERIFY, true],
	["non-verification extractor failure", "selector changed", false],
])
	test(`manualVerification: ${name}`, () => assert.equal(isManualVerificationError(error), manual));

test("visible retry engines: google excluded from recovery", () =>
	assert.deepEqual(
		findHeadlessBlockedEngines({
			perplexity: { error: PERPLEXITY_BLOCKED },
			chatgpt: { error: "ChatGPT verification required" },
			google: { error: "Google verification required" },
		}),
		["perplexity", "chatgpt"],
	));

// Recurrence: bin/search.mjs dropped the extractor's `_envelope` in all mode (2026-12), so an account wall whose text
// said "input not found" started visible recovery and a 5-minute wait that could never succeed.
test("login-required envelope suppresses visible recovery despite matching error text", () =>
	assert.deepEqual(
		findHeadlessBlockedEngines({
			perplexity: {
				error: PERPLEXITY_BLOCKED,
				_envelope: { blockedBy: "login-required" },
			},
		}),
		[],
	));
test("plain signup-wall error message does not trigger visible recovery", () =>
	assert.deepEqual(
		findHeadlessBlockedEngines({
			perplexity: {
				error:
					"Error: Perplexity requires sign-in — anonymous queries are blocked by a signup wall from this network. Sign in once via /greedy-visible (or `node bin/visible.mjs`), then retry; the shared Chrome profile keeps the session for headless runs.",
			},
		}),
		[],
	));
