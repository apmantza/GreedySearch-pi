#!/usr/bin/env node

// extractors/chatgpt.mjs
// Navigate chatgpt.com, submit query, wait for answer, extract answer + sources.
//
// Usage:
//   node extractors/chatgpt.mjs "<query>" [--tab <prefix>]
//
// Output (stdout): JSON { answer, sources, query, url }
// Errors go to stderr only — stdout is always clean JSON for piping.

import {
	buildEnvelope,
	cdp,
	clickCopyAndAwaitClipboard,
	formatAnswer,
	getOrOpenTab,
	handleError,
	injectClipboardInterceptor,
	jitter,
	logStage,
	outputJson,
	parseArgs,
	parseSourcesFromMarkdown,
	parseSourcesFromMarkdownRefStyle,
	prepareArgs,
	validateQuery,
	waitForSelector,
	waitForStreamComplete,
} from "./common.mjs";
import { dismissConsent, handleVerification } from "./consent.mjs";

const GLOBAL_VAR = "__chatgptClipboard";
// Two distinct chat surfaces on chatgpt.com:
//   * Signed-in conversations at /c/<uuid> use a ProseMirror editor
//     (`div.ProseMirror`) and `data-message-author-role` on responses.
//   * Anonymous /uc/<uuid> conversations (no sign-in) use a plain
//     `<textarea name="prompt">` and render the conversation as a list of
//     `<li data-message-role="user|assistant">` turns; the assistant turn
//     carries `data-message-complete` once streaming finishes.
// The dispatch happens in main() based on which selector resolves first.
const PROSE_SELECTOR = "div.ProseMirror";
const LANDING_TEXTAREA_SELECTOR = 'textarea[name="prompt"]';
const SEND_SELECTOR = 'button[data-testid="send-button"]';
const LANDING_SEND_SELECTOR = 'button[aria-label="Send message"]';
const COPY_SELECTOR = 'button[data-testid="copy-turn-action-button"]';

// Anonymous-chat response locator. The anonymous /uc/ surface renders the
// conversation as a list of semantic turns: <li data-message-role="user">
// for the query and <li data-message-role="assistant"
// data-message-complete> for the response (complete once streaming
// finishes). The old prose-marker slicing ("ChatGPT said:" / "You said:"
// literal labels) rotted when ChatGPT dropped those labels from the UI
// (2026-12); role attributes are locale-proof and whitespace-proof. A
// legacy `[data-message-author-role]` fallback keeps the extractor working
// against a signed-in-style DOM.
const CHATGPT_ANON_ASSISTANT_EXPR = `(() => {
	const lis = document.querySelectorAll('li[data-message-role="assistant"]');
	if (lis.length) return lis[lis.length - 1];
	const legacy = document.querySelectorAll('[data-message-author-role="assistant"]');
	return legacy.length ? legacy[legacy.length - 1] : null;
})()`;

const CHATGPT_RESPONSE_SELECTOR = String.raw`(() => {
	const all = document.querySelectorAll('[data-message-author-role]');
	let lastUserIdx = -1;
	for (let i = 0; i < all.length; i++) {
		if (all[i].getAttribute('data-message-author-role') === 'user') lastUserIdx = i;
	}
	if (lastUserIdx < 0) return null;
	let bestEl = null;
	let bestLen = 0;
	for (let i = lastUserIdx + 1; i < all.length; i++) {
		if (all[i].getAttribute('data-message-author-role') === 'assistant') {
			const len = (all[i].innerText || '').length;
			if (len > bestLen) { bestLen = len; bestEl = all[i]; }
		}
	}
	return bestEl;
})()`;

// Finds the copy button on the assistant message that comes AFTER the last
// user message (not the absolute last copy button on the page, which is the
// USER message's copy button when the assistant response is still empty).
const CHATGPT_ASSISTANT_COPY_CLICK_EXPR = `(() => {
	window.${GLOBAL_VAR} = '';
	const assistant = ${CHATGPT_RESPONSE_SELECTOR};
	const assistantCopy = assistant?.querySelector('${COPY_SELECTOR}');
	if (assistantCopy) assistantCopy.click();
})()`;

// ============================================================================
// ChatGPT-specific helpers
// ============================================================================

async function typeAndSubmit(tab, query) {
	// Prefer the in-conversation ProseMirror editor. The anonymous landing
	// page uses a plain <textarea name="prompt"> until the user signs in;
	// typing into it raises a sign-in modal mid-flow (handled by the
	// caller, which surfaces `blockedBy: "login-required"`).
	const targetSelector = PROSE_SELECTOR;
	await cdp(["click", tab, targetSelector]);
	await new Promise((r) => setTimeout(r, jitter(200)));

	// Type via execCommand — this is the only reliable way to insert text into
	// a ProseMirror editor (ChatGPT's input). CDP's Input.insertText targets
	// input/textarea elements and doesn't dispatch the synthetic events that
	// ProseMirror's editor view listens for, causing the send button to stay
	// disabled in all-mode under CDP contention.
	const typeResult = await cdp(
		[
			"eval",
			tab,
			`(() => {
				const editor = document.querySelector('${targetSelector}');
				if (!editor) return 'no-editor';
				editor.focus();
				const ok = document.execCommand('insertText', false, ${JSON.stringify(query)});
				return ok ? 'ok' : 'exec-failed';
			})()`,
		],
		5000,
	);
	if (typeResult !== "ok") {
		throw new Error(`ChatGPT type failed: ${typeResult}`);
	}
	await new Promise((r) => setTimeout(r, jitter(300)));

	// Click send button
	const sendCode = `
		(() => {
			const btn = document.querySelector('${SEND_SELECTOR}');
			if (!btn) return 'no-send';
			if (btn.disabled) return 'send-disabled';
			btn.click();
			return 'ok';
		})()
	`;
	const sendResult = await cdp(["eval", tab, sendCode]);
	if (sendResult === "no-send") throw new Error("ChatGPT send button not found");
	if (sendResult === "send-disabled")
		throw new Error("ChatGPT send button disabled — query was not registered");
	await new Promise((r) => setTimeout(r, jitter(300)));
}

/**
 * Anonymous-chat (chatgpt.com/uc/...) input flow. The landing page
 * surfaces a `<textarea name="prompt">` instead of a ProseMirror editor
 * and a `button[aria-label="Send message"]` instead of
 * `button[data-testid="send-button"]`. React tracks the textarea value
 * via a controlled-component pattern, so plain `el.value = …` is ignored;
 * we must call the native setter and dispatch an `input` event for React
 * to update its internal state.
 */
async function typeAndSubmitLanding(tab, query) {
	const code = `
		(() => {
			const ta = document.querySelector('${LANDING_TEXTAREA_SELECTOR}');
			if (!ta) return 'no-textarea';
			ta.focus();
			const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
			setter.call(ta, ${JSON.stringify(query)});
			ta.dispatchEvent(new Event('input', { bubbles: true }));
			const send = document.querySelector('${LANDING_SEND_SELECTOR}')
				|| Array.from(document.querySelectorAll('button')).find(b => b.getAttribute('aria-label') === 'Send message');
			if (!send) return 'no-send';
			if (send.disabled) return 'send-disabled';
			// The Send button is a submit-type button inside a form
			// (chatgpt anonymous /uc/ composer form). React binds its
			// onSubmit handler to the form, and calling the button
			// .click() method does not fire the synthetic submit event
			// React listens for — the textarea gets the query but
			// nothing submits. form.requestSubmit(send) fires both the
			// submit event on the form AND React's onSubmit handler.
			const form = send.form || send.closest('form');
			if (form && typeof form.requestSubmit === 'function') {
				form.requestSubmit(send);
			} else {
				send.click();
			}
			return 'ok';
		})()
	`;
	const result = await cdp(["eval", tab, code], 5000);
	if (result !== "ok") {
		throw new Error(`ChatGPT anonymous type/submit failed: ${result}`);
	}
}

/**
 * Wait for the anonymous `/uc/<uuid>` chat response. The assistant turn is
 * `li[data-message-role="assistant"]`; its `data-message-complete`
 * attribute marks the end of streaming and the "Stop generating" button
 * disappears with it. We resolve when the turn reports complete, or when
 * its text is stable across 2 polls with no stop button (covers a future
 * UI that drops the attribute), or at the deadline with whatever text has
 * rendered.
 */
async function waitForAnonymousResponse(tab, timeoutMs = 50000) {
	// The anonymous /uc/ stream can stall when another all-mode engine
	// foregrounds its tab. This is especially visible on research-length
	// answers: short answers finish before the next engine's keepalive fires,
	// while long answers remain at 0-17 chars until the wait times out.
	await bringToFront(tab, { required: true });
	let foregroundAttempts = 0;
	let foregroundInFlight = false;
	const maxForegroundAttempts = Math.ceil(timeoutMs / 4000);
	const keepForeground = setInterval(() => {
		if (foregroundInFlight) return;
		if (foregroundAttempts >= maxForegroundAttempts) {
			clearInterval(keepForeground);
			return;
		}
		foregroundAttempts++;
		foregroundInFlight = true;
		bringToFront(tab).finally(() => {
			foregroundInFlight = false;
		});
	}, 4000);
	const expr = `
		new Promise((resolve) => {
			const _deadline = Date.now() + ${timeoutMs};
			let _last = '';
			let _stable = 0;
			function _assistantEl() {
				return (${CHATGPT_ANON_ASSISTANT_EXPR});
			}
			function _poll() {
				try {
					const el = _assistantEl();
					const txt = el ? (el.innerText || '').trim() : '';
					const complete = el ? el.hasAttribute('data-message-complete') : false;
					const stopBtn = !!document.querySelector('button[aria-label="Stop generating"], button[data-testid="stop-button"]');
					if (txt && !stopBtn && (complete || txt === _last)) {
						_stable++;
						if (_stable >= 2) {
							resolve({ done: true, length: txt.length, body: txt });
							return;
						}
					} else {
						_stable = 0;
					}
					_last = txt;
					if (Date.now() < _deadline) setTimeout(_poll, 600);
					else resolve({ done: !!txt, length: txt.length, body: txt, reason: txt ? 'deadline-with-text' : 'no-response' });
				} catch (_) {
					resolve({ done: false, reason: 'poll-error', length: 0 });
				}
			}
			_poll();
		})
	`;
	try {
		const raw = await cdp(["eval", tab, expr], timeoutMs + 5000);
		try {
			return JSON.parse(raw);
		} catch {
			return { done: false, reason: "parse-error", length: 0 };
		}
	} finally {
		clearInterval(keepForeground);
	}
}

/**
 * Extract the assistant response text from the anonymous /uc/ page.
 * Strategy: read the last `li[data-message-role="assistant"]` turn
 * (legacy fallback: last `[data-message-author-role="assistant"]`). The
 * turn's innerText is exactly the answer — the footer ("ChatGPT is AI and
 * can make mistakes.") lives outside the turn element. Returns an empty
 * sources array (anonymous chat doesn't expose citation links).
 */
async function extractAnswerAnonymous(tab) {
	const raw = await cdp([
		"eval",
		tab,
		`(() => {
			const el = (${CHATGPT_ANON_ASSISTANT_EXPR});
			if (!el) return JSON.stringify({ answer: '', sources: [], skipped: 'no-assistant-turn' });
			const answer = (el.innerText || '').trim();
			return JSON.stringify({ answer, sources: [], skipped: answer ? null : 'empty' });
		})()`,
	]);
	try {
		return JSON.parse(raw);
	} catch {
		return { answer: "", sources: [], skipped: "parse-error" };
	}
}

const CHATGPT_STREAMING_EXPR = String.raw`(() => {
	const el = ${CHATGPT_RESPONSE_SELECTOR};
	return !!el?.querySelector('.streaming-animation,[data-is-streaming="true"]') ||
		!!document.querySelector('button[data-testid="stop-button"], button[aria-label="Stop generating"], button[aria-label*="Stop"]');
})()`;

/**
 * Wait for ChatGPT's response to finish streaming. Delegates to the shared
 * waitForStreamComplete in common.mjs with a custom selector that skips
 * the static homepage greeting card.
 *
 * Tuning (fixes premature-stability race for complex answers):
 *   minLength: 1    — kept low so short factual answers (e.g. "2 + 2 = 4.")
 *                      stabilize correctly. The previous run reported a 10-char
 *                      answer after 35s of waiting because minLength: 50 was
 *                      too high for short replies.
 *   stableRounds: 6  — require 6 rounds (~3.6s) of stable text. Complex
 *                      answers stream a header/title block ("Next.jsReactNext.js",
 *                      citation strips, etc.) that often stays at 19-40 chars
 *                      for ~1.5-2s before the body arrives. The previous
 *                      stableRounds: 3 (~1.8s) wasn't enough headroom; 6 rounds
 *                      forces the body content to land before the wait resolves.
 *                      Short answers like "2+2=4" stay stable at low length
 *                      and resolve quickly because the entire response
 *                      actually has finished.
 */
async function bringToFront(tab, { required = false } = {}) {
	try {
		await cdp(["evalraw", tab, "Page.bringToFront", "{}"], 5000);
		return true;
	} catch (error) {
		console.error(`[chatgpt] bringToFront failed: ${error.message}`);
		if (required) throw error;
		return false;
	}
}

async function waitForResponse(tab, timeoutMs = 35000) {
	await bringToFront(tab, { required: true });
	let foregroundAttempts = 0;
	let foregroundInFlight = false;
	const keepForeground = setInterval(() => {
		if (foregroundInFlight) return;
		if (foregroundAttempts >= 8) {
			console.error("[chatgpt] stopping foreground keepalive after 8 attempts");
			clearInterval(keepForeground);
			return;
		}
		foregroundAttempts++;
		foregroundInFlight = true;
		bringToFront(tab).finally(() => {
			foregroundInFlight = false;
		});
	}, 4000);
	try {
		return await waitForStreamComplete(tab, {
			timeout: timeoutMs,
			interval: 700,
			stableRounds: 5,
			minLength: 1,
			selector: CHATGPT_RESPONSE_SELECTOR,
			isStreamingExpr: CHATGPT_STREAMING_EXPR,
		});
	} finally {
		clearInterval(keepForeground);
	}
}

/**
 * Node-side fallback for chatgpt stream completion. Used when the in-browser
 * poll times out (typically because Chrome throttles background tabs to 1Hz
 * when 3+ extractors run in parallel in `all` mode). Polls the same
 * greeting-card-skipping selector via short independent Runtime.evaluate
 * calls so the WebSocket is free between polls.
 */
async function pollForResponseNodeSide(tab, maxMs = 15000) {
	const deadline = Date.now() + maxMs;
	let lastLen = 0;
	let stableRounds = 0;
	while (Date.now() < deadline) {
		const result = await cdp(
			["eval", tab, `${CHATGPT_RESPONSE_SELECTOR}?.innerText?.length ?? 0`],
			4000,
		).catch(() => "0");
		const len = parseInt(result, 10) || 0;
		if (len >= 1 && len === lastLen) {
			stableRounds++;
			if (stableRounds >= 3) return len;
		} else {
			lastLen = len;
			stableRounds = 0;
		}
		await new Promise((r) => setTimeout(r, 1200));
	}
	return lastLen;
}

async function extractAnswerFromDom(tab) {
	const raw = await cdp([
		"eval",
		tab,
		String.raw`
		(() => {
			const assistant = ${CHATGPT_RESPONSE_SELECTOR};
			if (!assistant) {
				const skipped = document.querySelector('[data-message-author-role="user"]')
					? 'no-assistant-response'
					: 'no-user-message';
				return JSON.stringify({
					answer: '',
					sources: [],
					skipped,
				});
			}
			const streaming = !!assistant.querySelector('.streaming-animation,[data-is-streaming="true"]') ||
				!!document.querySelector('button[data-testid="stop-button"], button[aria-label="Stop generating"], button[aria-label*="Stop"]');
			const answer = (assistant.innerText || assistant.textContent || '').trim();
			const seen = new Set();
			const sources = [];
			for (const link of assistant.querySelectorAll('a[href]')) {
				const url = link.href;
				if (!url || seen.has(url)) continue;
				seen.add(url);
				const title = (link.innerText || link.textContent || '').replace(/\s+/g, ' ').trim();
				sources.push({ title, url });
				if (sources.length >= 10) break;
			}
			return JSON.stringify({ answer, sources, streaming });
		})()
	`,
	]);
	try {
		return JSON.parse(raw);
	} catch (error) {
		console.error(
			`[chatgpt] DOM fallback JSON parse failed (${raw.length} chars): ${error.message}`,
		);
		return { answer: "", sources: [], skipped: "parse-error" };
	}
}

async function extractAnswer(tab, env) {
	// Click the copy button on the assistant's response (after the last
	// user message). The old `buttons[buttons.length - 1]` picked the
	// absolute last copy button on the page — which is the USER message's
	// copy button when the assistant response is still empty (0 chars) and
	// has no copy button of its own. That copied the user's query into
	// the clipboard interceptor and returned it as the "answer".
	//
	// If the assistant message has no copy button yet (still streaming, or
	// the React tree hasn't rendered the button after streaming completed),
	// we deliberately click NOTHING rather than falling back to the last
	// copy button on the page. An empty clipboard routes us to the DOM
	// fallback, which correctly targets the assistant message after the
	// last user message and returns its innerText.
	let answer = await clickCopyAndAwaitClipboard(
		tab,
		CHATGPT_ASSISTANT_COPY_CLICK_EXPR,
		GLOBAL_VAR,
		{ timeoutMs: 2600, retryClick: 600 },
	);
	env.clipboardEmpty = !answer;

	let domFallback = null;
	if (!answer) {
		domFallback = await extractAnswerFromDom(tab);
		if (domFallback.streaming) {
			return { answer: "", sources: [], skipped: "still-streaming" };
		}
		answer = domFallback.answer;
		env.fallbackUsed = answer ? "dom" : null;
	}

	// Reject suspicious DOM-fallback answers: header-only text (e.g. the
	// "Next.jsReactNext.js" title block ChatGPT renders before the body
	// streams in) and query-echoed text. These were the failure modes the
	// earlier stream-wait race was producing — minLength: 1 + stableRounds: 3
	// resolved too early on the header. The tightened stream-wait covers
	// the common case; this guard catches the tail where the wait still
	// resolved prematurely under CDP contention with parallel extractors.
	//
	// Heuristic: a real answer is either long (> 50 chars) or matches the
	// shape of a short factual answer (10-50 chars and contains at least
	// one punctuation/space-delimited word). The 5-char absolute floor
	// catches the "Gemini said"/"Next.jsReactNext.js" header stubs that
	// the old path let through.
	//
	// Return an empty result (NOT throw) so the caller's retry loop can
	// re-wait and try again. The retry path itself is the right place
	// for backoff, not here.
	if (answer) {
		const trimmed = answer.trim();
		const looksLikeShortAnswer =
			trimmed.length >= 5 && trimmed.length <= 50 && /\s|[.,!?;:]/.test(trimmed);
		const looksLikeLongAnswer = trimmed.length > 50;
		const words = trimmed.split(/\s+/).filter(Boolean);
		const domainRepeats = (
			trimmed.match(/\b[a-z0-9-]+\.(?:com|org|net|dev|io)\b/gi) || []
		).length;
		const looksLikeCitationStub =
			domainRepeats >= 4 &&
			domainRepeats >= Math.max(3, Math.floor(words.length / 3));
		if (
			(!looksLikeShortAnswer && !looksLikeLongAnswer) ||
			looksLikeCitationStub
		) {
			console.error(
				`[chatgpt] DOM fallback answer suspicious (${trimmed.length} chars, domainRepeats=${domainRepeats}: ${JSON.stringify(trimmed.slice(0, 80))}) — returning empty for caller to retry`,
			);
			env.fallbackUsed = null;
			return {
				answer: "",
				sources: [],
				skipped: looksLikeCitationStub ? "citation-stub" : "header-stub",
			};
		}
	}
	if (!answer) {
		return { answer: "", sources: [], skipped: "no-answer" };
	}

	// Parse sources from both inline/reference-style markdown links and DOM links
	// (DOM fallback preserves sources even when native clipboard copy fails).
	const sourcesInline = parseSourcesFromMarkdown(answer);
	const sourcesRef = parseSourcesFromMarkdownRefStyle(answer);
	const sourceMap = new Map();
	for (const s of [
		...(domFallback?.sources || []),
		...sourcesRef,
		...sourcesInline,
	]) {
		if (s?.url && !sourceMap.has(s.url)) sourceMap.set(s.url, s);
	}
	const sources = Array.from(sourceMap.values()).slice(0, 10);

	return { answer: answer.trim(), sources };
}

// ============================================================================
// Main
// ============================================================================

const USAGE = 'Usage: node extractors/chatgpt.mjs "<query>" [--tab <prefix>]\n';

async function main() {
	const args = await prepareArgs(process.argv.slice(2));
	validateQuery(args, USAGE);

	const { query, tabPrefix, short } = parseArgs(args);
	const startTime = Date.now();
	const mode =
		process.env.GREEDY_SEARCH_VISIBLE === "1" ? "visible" : "headless";

	const env = {
		engine: "chatgpt",
		mode,
		clipboardEmpty: null,
		fallbackUsed: null,
		blockedBy: null,
		verificationResult: null,
		inputReady: null,
	};

	try {
		if (!tabPrefix) await cdp(["list"]);
		const tab = await getOrOpenTab(tabPrefix);

		const currentUrl = await cdp(["eval", tab, "document.location.href"]).catch(
			() => "",
		);
		let onChatGPT = false;
		try {
			onChatGPT = new URL(currentUrl).hostname.toLowerCase() === "chatgpt.com";
		} catch {}

		if (!onChatGPT) {
			logStage(env, "nav", startTime);
			await cdp(["nav", tab, "https://chatgpt.com"], 20000);
			// Cloudflare's edge can serve a brief Turnstile interstitial
			// (~800-1500ms) before the page transitions to chatgpt.com/.
			// 600ms was too short — the verifier caught the interstitial
			// and tripped visible recovery. 1200ms gives the interstitial
			// time to clear without meaningfully extending clean-path
			// nav times.
			await new Promise((r) => setTimeout(r, 1200));
		}
		logStage(env, "consent", startTime);
		await dismissConsent(tab, cdp);
		logStage(env, "verification", startTime);
		const verificationResult = await handleVerification(tab, cdp, 10000);
		env.verificationResult = verificationResult;
		if (verificationResult === "needs-human") {
			env.blockedBy = "cloudflare-closed-shadow-dom";
			throw new Error(
				"ChatGPT is showing a Cloudflare Turnstile challenge that auto-clicking could not clear — please solve it in the visible browser window",
			);
		}
		// Verification was auto-cleared (button clicked via CDP pierce).
		// Wait for the chat UI to render before continuing.
		if (verificationResult === "clicked") {
			await new Promise((r) => setTimeout(r, 2500));
		}

		logStage(env, "input-wait", startTime);
		// Two distinct chat surfaces on chatgpt.com:
		//   * Signed-in: ProseMirror editor + `data-message-author-role`
		//     assistant messages + `button[data-testid="send-button"]`.
		//   * Anonymous /uc/<uuid>: plain <textarea name="prompt"> +
		//     `button[aria-label="Send message"]` + turns rendered as
		//     `li[data-message-role="assistant"]`.
		// Try the signed-in selector first; fall back to the textarea
		// when the user is anonymous. The dispatch flag (`usedLandingInput`)
		// picks the right type/submit/wait/extract path downstream.
		let inputReady = await waitForSelector(tab, PROSE_SELECTOR, 8000, 400);
		let usedLandingInput = false;
		if (!inputReady) {
			inputReady = await waitForSelector(
				tab,
				LANDING_TEXTAREA_SELECTOR,
				4000,
				400,
			);
			usedLandingInput = !!inputReady;
		}
		env.inputReady = inputReady;
		env.usedLandingInput = usedLandingInput;
		if (!inputReady) {
			const bodyText = await cdp([
				"eval",
				tab,
				`document.body?.innerText || ''`,
			]).catch(() => "");
			if (LOGIN_WALL_PATTERN.test(bodyText)) {
				env.blockedBy = "login-required";
				throw new Error(
					"ChatGPT requires sign-in — please sign in in the visible browser window",
				);
			}
			throw new Error(
				"ChatGPT input not found — page may be blocked or in unexpected state",
			);
		}

		let answer = "";
		let sources = [];

		if (usedLandingInput) {
			// ----- Anonymous /uc/<uuid> flow -----
			// ChatGPT's anonymous landing page silently drops a submit while its
			// tab is hidden: requestSubmit() returns and the textarea clears, but
			// no /uc/ conversation is created and no assistant turn ever renders.
			// In `all` mode this tab is created 3rd of 4 and sits in the
			// background — solo runs work only because the fresh tab happens to
			// be foreground. Foreground the tab before submitting and keep it
			// foregrounded in waitForAnonymousResponse: long anonymous answers
			// also stall when Gemini's all-mode keepalive takes the foreground.
			await bringToFront(tab, { required: true });
			logStage(env, "type-and-submit", startTime);
			await typeAndSubmitLanding(tab, query);
			logStage(env, "stream-wait", startTime);
			let anonResult;
			try {
				anonResult = await waitForAnonymousResponse(tab, 50000);
			} catch (anonErr) {
				console.error(
					`[chatgpt] anonymous stream wait failed (${anonErr.message}); proceeding to extract`,
				);
				anonResult = { done: false, reason: "wait-error", length: 0 };
			}
			env.assistantTextLen = anonResult?.length || 0;
			logStage(env, "extract", startTime);
			const extracted = await extractAnswerAnonymous(tab);
			env.fallbackUsed = extracted.answer ? "anonymous-dom" : null;
			answer = extracted.answer;
			sources = extracted.sources || [];
			if (!answer) {
				env.blockedBy = "no-response";
				env.skipped = extracted.skipped || null;
				throw new Error(
					"ChatGPT anonymous response did not render — assistant text never appeared",
				);
			}
		} else {
			// ----- Signed-in /c/<uuid> flow (existing behavior) -----
			logStage(env, "clipboard-inject", startTime);
			await injectClipboardInterceptor(tab, GLOBAL_VAR);
			logStage(env, "type-and-submit", startTime);
			await typeAndSubmit(tab, query);

			logStage(env, "stream-wait", startTime);
			// waitForStreamComplete handles the in-browser poll in a single
			// Runtime.evaluate call. If the response is still streaming past
			// 20s (slow under tab throttling in `all` mode), fall back to
			// node-side polls that release the WebSocket between each call.
			// Together they stay well within the engine's 80s outer budget.
			let asstLen = 0;
			try {
				asstLen = await waitForResponse(tab, 20000);
			} catch (streamErr) {
				console.error(
					`[chatgpt] in-browser stream wait failed (${streamErr.message}); falling back to node-side polling`,
				);
				logStage(env, "stream-poll-fallback", startTime);
				asstLen = await pollForResponseNodeSide(tab, 15000);
			}
			env.assistantTextLen = asstLen;
			if (asstLen < 1) {
				console.error(
					"[chatgpt] Warning: assistant response may not have completed",
				);
			}

			logStage(env, "extract", startTime);
			// Retry extract up to 3 times with 2s delays. After stream-wait
			// times out in all-mode under CDP contention, the assistant message
			// may still be rendering. A short retry loop catches the response
			// once it lands without burning the full 60s engine budget.
			//
			// Each retry first re-runs waitForResponse (which the tightened
			// minLength=50 + stableRounds=5 makes more accurate), so we don't
			// just blindly re-click the copy button on a still-streaming
			// assistant message.
			let extractResult;
			for (let attempt = 0; attempt < 3; attempt++) {
				// Re-wait on retries (attempt 0 already waited; attempts 1-2
				// didn't because we already passed waitForResponse once). Skip
				// the wait on attempt 0 to avoid a redundant 20s budget burn.
				if (attempt > 0) {
					try {
						await waitForResponse(tab, 10000);
					} catch {
						// Best-effort: fall through to extract which itself
						// returns empty on a still-streaming page.
					}
				}
				extractResult = await extractAnswer(tab, env);
				if (extractResult.answer) break;
				if (attempt < 2) {
					console.error(
						`[chatgpt] Extract attempt ${attempt + 1} returned empty, retrying in 2s...`,
					);
					await new Promise((r) => setTimeout(r, 2000));
				}
			}
			answer = extractResult.answer;
			sources = extractResult.sources;
			if (!answer) {
				env.blockedBy = "no-response";
				env.skipped = extractResult.skipped || null;
				let message = "ChatGPT returned no answer — assistant never responded";
				if (extractResult.skipped === "no-user-message") {
					message = "ChatGPT still on homepage — query was not submitted";
				} else if (extractResult.skipped === "no-assistant-response") {
					message = "ChatGPT did not return an assistant response after submit";
				} else if (
					extractResult.skipped === "header-stub" ||
					extractResult.skipped === "citation-stub" ||
					extractResult.skipped === "still-streaming"
				) {
					message =
						"ChatGPT response did not finish rendering after 3 retries — assistant never rendered the body";
				}
				throw new Error(message);
			}
		}
		// Both paths above throw on an empty answer, so reaching here means
		// we have one. (The old outer `if (!answer)` guard here was dead code
		// that referenced an undefined `skipped` — removed; it would have
		// thrown a ReferenceError had either path ever stopped throwing.)
		logStage(env, "done", startTime);

		const finalUrl = await cdp(["eval", tab, "document.location.href"]).catch(
			() => "https://chatgpt.com",
		);
		env.durationMs = Date.now() - startTime;
		outputJson({
			query,
			url: finalUrl,
			answer: formatAnswer(answer, short),
			sources,
			_envelope: buildEnvelope(env),
		});
	} catch (e) {
		env.durationMs = Date.now() - startTime;
		console.error(
			`[chatgpt] error during stage '${env.lastStage || "unknown"}': ${e.message}`,
		);
		handleError(e, buildEnvelope(env));
	}
}

main();
