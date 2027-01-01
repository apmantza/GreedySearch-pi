// extractors/chatgpt-page.mjs — Reading ChatGPT's signed-out page.
//
// These are expressions to run in the page.

// Anonymous-chat response locator. The anonymous /uc/ surface renders the
// conversation as a list of semantic turns: <li data-message-role="user">
// for the query and <li data-message-role="assistant"
// data-message-complete> for the response (complete once streaming
// finishes). The old prose-marker slicing ("ChatGPT said:" / "You said:"
// literal labels) rotted when ChatGPT dropped those labels from the UI
// (2026-12); role attributes are locale-proof and whitespace-proof. A
// legacy `[data-message-author-role]` fallback keeps the extractor working
// against a signed-in-style DOM.
export const ANONYMOUS_ANSWER = `(() => {
	const lis = document.querySelectorAll('li[data-message-role="assistant"]');
	if (lis.length) return lis[lis.length - 1];
	const legacy = document.querySelectorAll('[data-message-author-role="assistant"]');
	return legacy.length ? legacy[legacy.length - 1] : null;
})()`;

// Takes the answer's place when ChatGPT wants a sign-in first, probably after
// too many free answers (seen 2027-01-01, under a second after sending).
const SIGN_IN_GATE = '[data-gate-kind="force_login"]';

/**
 * Resolves in the page with { done, length, reason }: when the answer is
 * complete, when ChatGPT asks for a sign-in instead, or at the deadline.
 */
export const waitForAnonymousAnswer = (timeoutMs) => `
new Promise((resolve) => {
	const _deadline = Date.now() + ${timeoutMs};
	let _last = '';
	let _stable = 0;
	function _assistantEl() {
		return (${ANONYMOUS_ANSWER});
	}
	function _poll() {
		try {
			const el = _assistantEl();
			const txt = el ? (el.innerText || el.textContent || '').trim() : '';
			const complete = el ? el.hasAttribute('data-message-complete') : false;
			const stopBtn = !!document.querySelector('button[aria-label="Stop generating"], button[data-testid="stop-button"]');
			if (!txt && document.querySelector('${SIGN_IN_GATE}')) {
				resolve({ done: false, length: 0, reason: 'login-required' });
				return;
			}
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
