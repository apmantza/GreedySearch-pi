// extractors/gemini-page.mjs — Reading Gemini's page, in either of its layouts.
//
// Google serves two layouts at once, and one browser can get both within a
// minute (seen 2027-01-01):
//   old: <model-response> with <message-content>, aria-busy, <mat-icon> buttons
//   new: [data-test-id="model-response"] with a [role="toolbar"] under the
//        answer, a [data-test-id="stop-button"] while it writes, and icons that
//        are spans holding the icon's name
// These are expressions to run in the page. None of them matches visible words,
// which change with the language.

import { SELECTORS } from "./selectors.mjs";

const S = SELECTORS.gemini;

const LATEST_RESPONSE = `Array.from(document.querySelectorAll('${S.response}')).pop()`;

/**
 * The latest answer as { text, links }, without the label above it or the
 * buttons under it. The links include its sources. Empty until Gemini starts to
 * write.
 */
export const READ_ANSWER = String.raw`(() => {
	const resp = ${LATEST_RESPONSE};
	if (!resp) return { text: '', links: [] };
	const textOf = (el) => (el.innerText || el.textContent || '').trim();
	const body =
		resp.querySelector('message-content') ||
		resp.querySelector('[role="toolbar"]')?.previousElementSibling;
	let text = textOf(body || resp);
	// The old layout puts a "Gemini said" line, in the page's language, on top.
	if (!body && resp.localName === 'model-response' && text.includes('\n')) {
		text = text.slice(text.indexOf('\n') + 1).trim();
	}
	const links = Array.from(resp.querySelectorAll('a[href]'), (a) => ({
		title: textOf(a).replace(/\s+/g, ' '),
		url: a.href,
	}));
	// A source is a button. Its address is only in the click data, as base64 of JSON.
	for (const chip of resp.querySelectorAll('source-inline-chip button[jslog]')) {
		try {
			const [, data] = chip.getAttribute('jslog').match(/BardVeMetadataKey:([^;]+)/);
			const url = JSON.parse(atob(data)).flat().find((v) => /^https?:/.test(v));
			if (url) links.push({ title: textOf(chip.querySelector('.source-title') || chip), url });
		} catch {}
	}
	return { text, links };
})()`;

/** Whether Gemini is still writing the latest answer. */
export const IS_WRITING = `(() => {
	if (document.querySelector('${S.stopButton}')) return true;
	return !!${LATEST_RESPONSE}?.querySelector('[aria-busy="true"]');
})()`;

/**
 * The button that copies the latest answer: not the one that copies the
 * question, and not a code block's unless there is no other.
 */
export const FIND_COPY_BUTTON = `(() => {
	const resp = ${LATEST_RESPONSE};
	if (!resp) return null;
	const inToolbar = Array.from(
		resp.querySelectorAll('[role="toolbar"] button'),
	).find((b) => b.textContent.trim() === 'content_copy');
	if (inToolbar) return inToolbar;
	const buttons = Array.from(resp.querySelectorAll('${S.copyButton}'));
	const inCode = (b) =>
		b.closest('pre, code, code-block, .code-block, .code-container');
	return buttons.filter((b) => !inCode(b)).pop() || buttons.pop() || null;
})()`;

/** Whether the copied text is the question: its button was clicked before the answer had one. */
export function isQuestion(copied, question) {
	const plain = (text) => text.toLowerCase().replace(/\s+/g, " ").trim();
	return Boolean(copied) && plain(copied) === plain(question);
}

/**
 * The copied text is what Gemini wrote. The text on the page has lost its formatting, and a block of JSON is shown there
 * as a tree, so it is only for when the copy is empty, the question, or a small piece of the answer.
 */
export function bestAnswer(copied, onPage, question) {
	const answer = copied.trim();
	const isPiece =
		onPage.includes(answer) && onPage.length > answer.length * 2;
	return onPage && (!answer || isPiece || isQuestion(answer, question))
		? onPage
		: answer;
}
