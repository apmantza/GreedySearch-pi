// extractors/google-page.mjs — Reading Google's AI Mode page

import { SELECTORS } from "./selectors.mjs";

const S = SELECTORS.google;

/**
 * An expression to run in the page. It gives JSON of `{ answer, sources }`. A source with `needsRedirect` has an address
 * of Google's that leads to the real one.
 */
export const READ_ANSWER = String.raw`(() => {
	const el = document.querySelector('${S.answerContainer}');
	if (!el) return JSON.stringify({ answer: '', sources: [] });
	const textOf = (el) => (el?.innerText ?? el?.textContent ?? '').trim();
	const sources = Array.from(document.querySelectorAll('${S.sourceLink}'), (a) => {
		const redirect = a.pathname === '/goto' && new URL(a.href).searchParams.has('url');
		if (!redirect && ${JSON.stringify(S.sourceExclude)}.some((part) => a.href.includes(part))) return null;
		const card = a.closest('${S.sourceHeadingParent}') || a.parentElement?.parentElement;
		const heading = card?.querySelector('h3, [role=heading]');
		const title = textOf(heading) || textOf(a) || textOf(a.parentElement) || textOf(card);
		return {
			url: a.href.split('#')[0],
			title: title.split('\n')[0].trim().slice(0, 100),
			needsRedirect: redirect,
		};
	})
		.filter((source) => source?.url.length > 10)
		.filter((source, i, all) => all.findIndex((other) => other.url === source.url) === i)
		.slice(0, 10);
	// Notes for screen readers around a marked passage. They are out of sight, but not out of its text.
	for (const note of el.querySelectorAll('mark [data-skip-highlighting]')) note.remove();
	return JSON.stringify({ answer: textOf(el), sources });
})()`;
