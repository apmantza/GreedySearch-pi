#!/usr/bin/env node

// extractors/google-ai.mjs
// Navigate Google AI Mode (udm=50), wait for answer, return clean answer + sources.
//
// Usage:
//   node extractors/google-ai.mjs "<query>" [--tab <prefix>]
//
// Output (stdout): JSON { answer, sources, query, url }
// Errors go to stderr only — stdout is always clean JSON for piping.

import {
	cdp,
	formatAnswer,
	getOrOpenTab,
	handleError,
	jitter,
	outputJson,
	parseArgs,
	prepareArgs,
	TIMING,
	validateQuery,
	waitForStreamComplete,
} from "./common.mjs";
import { dismissConsent, handleVerification } from "./consent.mjs";
import { SELECTORS } from "./selectors.mjs";

const S = SELECTORS.google;

const MIN_ANSWER_LENGTH = 50;
const MAX_SOURCE_REDIRECTS = 6;
const SOURCE_REDIRECT_TIMEOUT_MS = 5000;

/**
 * Google AI Mode now emits citations as /goto?url=<opaque-token> rather than
 * direct external hrefs. Resolve a bounded batch in background tabs, then
 * always close them. Unresolved redirects are omitted: a google.com/goto URL
 * is not a useful research source and would only produce a failed fetch.
 */
async function resolveSourceRedirects(tab, sources) {
	const pending = sources
		.map((source, index) => ({ source, index }))
		.filter(({ source }) => source.needsRedirect)
		.slice(0, MAX_SOURCE_REDIRECTS);
	if (pending.length === 0) {
		return sources.map(({ needsRedirect: _needsRedirect, ...source }) => source);
	}

	const created = [];
	const byTarget = new Map();
	const resolved = new Map();
	try {
		await Promise.all(
			pending.map(async ({ source, index }) => {
				try {
					const raw = await cdp([
						"evalraw",
						tab,
						"Target.createTarget",
						JSON.stringify({ url: source.url, background: true }),
					]);
					const { targetId } = JSON.parse(raw);
					if (!targetId) return;
					created.push(targetId);
					byTarget.set(targetId, index);
				} catch {
					// A single failed redirect must not discard the other sources.
				}
			}),
		);

		const deadline = Date.now() + SOURCE_REDIRECT_TIMEOUT_MS;
		while (byTarget.size > 0 && Date.now() < deadline) {
			try {
				const raw = await cdp([
					"evalraw",
					tab,
					"Target.getTargets",
					"{}",
				]);
				const { targetInfos = [] } = JSON.parse(raw);
				for (const info of targetInfos) {
					const index = byTarget.get(info.targetId);
					const url = typeof info.url === "string" ? info.url.split("#")[0] : "";
					if (
						index === undefined ||
						!/^https?:/.test(url) ||
						S.sourceExclude.some((excluded) => url.includes(excluded))
					) {
						continue;
					}
					resolved.set(index, url);
					byTarget.delete(info.targetId);
				}
			} catch {
				// Retry until the shared batch deadline; cleanup still runs below.
			}
			if (byTarget.size > 0) {
				await new Promise((resolve) => setTimeout(resolve, 200));
			}
		}
	} finally {
		await Promise.allSettled(
			created.map((targetId) =>
				cdp([
					"evalraw",
					tab,
					"Target.closeTarget",
					JSON.stringify({ targetId }),
				]),
			),
		);
	}

	// Include create failures and citations beyond the bounded batch, not just
	// targets that were still pending when the shared deadline expired.
	const unresolvedCount = sources.reduce(
		(count, source, index) =>
			count + (source.needsRedirect && !resolved.has(index) ? 1 : 0),
		0,
	);
	if (unresolvedCount > 0) {
		process.stderr.write(
			`[google] unresolved source redirects: ${unresolvedCount}\n`,
		);
	}
	const seen = new Set();
	return sources.flatMap(({ needsRedirect, ...source }, index) => {
		const url = needsRedirect ? resolved.get(index) : source.url;
		if (!url || seen.has(url)) return [];
		seen.add(url);
		return [{ ...source, url }];
	});
}

async function extractAnswer(tab) {
	const excludeFilter = S.sourceExclude
		.map((e) => `!a.href.includes('${e}')`)
		.join(" && ");
	const raw = await cdp([
		"eval",
		tab,
		String.raw`
    (function() {
      var el = document.querySelector('${S.answerContainer}');
      if (!el) return JSON.stringify({ answer: '', sources: [] });
      var answer = el.innerText.trim();
      var sources = Array.from(document.querySelectorAll('${S.sourceLink}'))
        .filter(a => (a.pathname === '/goto' && new URL(a.href).searchParams.has('url')) || (${excludeFilter}))
        .map(a => {
          var redirect = a.pathname === '/goto' && new URL(a.href).searchParams.has('url');
          var card = a.closest('${S.sourceHeadingParent}') || a.parentElement?.parentElement;
          var heading = card?.querySelector('h3, [role=heading]')?.innerText;
          var fallback = a.innerText?.trim() || a.parentElement?.innerText?.trim() || card?.innerText?.trim() || '';
          var title = (heading || fallback).split('\n').map(s => s.trim()).find(Boolean) || '';
          return { url: a.href.split('#')[0], title: title.slice(0, 100), needsRedirect: redirect };
        })
        .filter(s => s.url && s.url.length > 10)
        .filter((v, i, arr) => arr.findIndex(x => x.url === v.url) === i)
        .slice(0, 10);
      return JSON.stringify({ answer, sources });
    })()
  `,
	]);
	let parsed;
	try {
		parsed = JSON.parse(raw);
	} catch (error) {
		throw new Error(`Google answer extraction returned invalid JSON: ${error.message}`);
	}
	return {
		answer: parsed.answer,
		sources: await resolveSourceRedirects(tab, parsed.sources),
	};
}

// ============================================================================
// Main
// ============================================================================

const USAGE =
	'Usage: node extractors/google-ai.mjs "<query>" [--tab <prefix>]\n';

async function main() {
	const args = await prepareArgs(process.argv.slice(2));
	validateQuery(args, USAGE);

	const { query, tabPrefix, short, locale } = parseArgs(args);

	try {
		// Only refresh page list when creating a fresh tab (no prefix provided)
		if (!tabPrefix) await cdp(["list"]);
		const tab = await getOrOpenTab(tabPrefix);

		// Build URL with language parameter (default to English)
		const langParam = locale ? `&hl=${encodeURIComponent(locale)}` : "&hl=en";
		const url = `https://www.google.com/search?q=${encodeURIComponent(query)}&udm=50${langParam}`;
		await new Promise((r) => setTimeout(r, jitter(TIMING.postNav)));
		await dismissConsent(tab, cdp);

		// If consent redirected us away, navigate back
		const currentUrl = await cdp(["eval", tab, "document.location.href"]).catch(
			() => "",
		);
		if (!currentUrl.includes("google.com/search")) {
			await cdp(["nav", tab, url], 20000);
			await new Promise((r) => setTimeout(r, jitter(TIMING.postNav)));
		}

		// Handle "verify you're human" — auto-click simple buttons, wait for user on hard CAPTCHA
		const verifyResult = await handleVerification(tab, cdp, 10000);
		if (verifyResult === "needs-human")
			throw new Error(
				"Google verification required — could not be completed automatically",
			);
		if (verifyResult === "clicked" || verifyResult === "cleared-by-user") {
			// Re-navigate to the search URL after verification
			await cdp(["nav", tab, url], 20000);
			await new Promise((r) => setTimeout(r, jitter(TIMING.postNav)));
		}

		await waitForStreamComplete(tab, {
			timeout: 30000,
			stableRounds: 5,
			selector: `document.querySelector('${S.answerContainer}')`,
			minLength: MIN_ANSWER_LENGTH,
		});

		const { answer, sources } = await extractAnswer(tab);
		if (!answer)
			throw new Error(
				"No answer extracted — Google AI Mode may not have responded",
			);

		const finalUrl = await cdp(["eval", tab, "document.location.href"]).catch(
			() => url,
		);
		outputJson({
			query,
			url: finalUrl,
			answer: formatAnswer(answer, short),
			sources,
		});
	} catch (e) {
		handleError(e);
	}
}

main();
