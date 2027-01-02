// extractors/chatgpt-page.mjs — Reading ChatGPT's signed-out page.
//
// These are expressions to run in the page.

// Signed in, the question goes in an editor; signed out, in a plain text box.
export const SIGNED_IN_INPUT = "div.ProseMirror";
export const SIGNED_OUT_INPUT = 'textarea[name="prompt"]';
export const SIGNED_OUT_SEND = 'button[aria-label="Send message"]';

/**
 * Resolves with the kind of page it is once it takes a question: "signed-in" or
 * "signed-out", or "" at the deadline. The signed-out text box is there before
 * the page's scripts are; these switch its send button on (seen 2027-01-02). In
 * case that waits for text, as it once did, the box alone will do after 3s.
 */
export const waitForInput = (timeoutMs) => `new Promise((resolve) => {
	const started = Date.now();
	(function look() {
		const waited = Date.now() - started;
		if (document.querySelector('${SIGNED_IN_INPUT}')) return resolve('signed-in');
		const ready = document.querySelector('${SIGNED_OUT_SEND}')?.disabled === false || waited > 3000;
		if (ready && document.querySelector('${SIGNED_OUT_INPUT}')) return resolve('signed-out');
		if (waited > ${timeoutMs}) return resolve('');
		setTimeout(look, 100);
	})();
})`;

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

const menuButton = (icon) =>
	`answer?.querySelector('use[href="#lightweight-conversation-${icon}"]')?.closest('button')`;

/**
 * Opens the menu under the answer. Resolves with where its sources entry is, as
 * "x,y", or with "" when the answer has none. That entry needs a real mouse
 * click: it ignores one from the page (seen 2027-01-02).
 */
export const OPEN_ANSWER_MENU = `(async () => {
	const answer = ${ANONYMOUS_ANSWER};
	const entry = ${menuButton("sources")};
	if (!entry) return '';
	const more = ${menuButton("more")};
	// In the middle of the page, where the box for the next question does not cover it.
	more?.scrollIntoView({ block: 'center' });
	// Just after the answer is written, the button is there but does nothing yet.
	const deadline = Date.now() + 3000;
	while (Date.now() < deadline) {
		more?.click();
		await new Promise((r) => setTimeout(r, 300));
		const { x, y, width, height } = entry.getBoundingClientRect();
		if (width) return [x + width / 2, y + height / 2].join();
	}
	return '';
})()`;

/**
 * Resolves with the answer's sources as JSON: those in the panel that the menu's
 * entry opens, waiting at most timeoutMs for it, then the links in the answer.
 */
export const readSources = (timeoutMs) => String.raw`(async () => {
	const inPanel = () => [...document.querySelectorAll('[data-assistant-sources-dialog] a[href]')];
	const deadline = Date.now() + ${timeoutMs};
	while (!inPanel().length && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50));
	const textOf = (el) => (el?.textContent || '').replace(/\s+/g, ' ').trim();
	// The site's name and the page's title, in either order: the longer one says more.
	const titleOf = (a) => {
		const strong = a.querySelector('strong');
		const [one, other] = [textOf(strong?.previousElementSibling), textOf(strong)];
		return (one.length > other.length ? one : other) || textOf(a);
	};
	const answer = ${ANONYMOUS_ANSWER};
	return JSON.stringify([
		...inPanel().map((a) => ({ title: titleOf(a), url: a.href })),
		...[...(answer?.querySelectorAll('a[href]') || [])].map((a) => ({ title: textOf(a), url: a.href })),
	]);
})()`;
