// src/search/research/actions.mjs — What a round does: planning its searches and fetches, and running them.

import { runChildSearch } from "../child-search.mjs";
import {
	buildSourceRegistry,
	classifySourceType,
	normalizeUrl,
	trimText,
} from "../sources.mjs";
import { parseStructuredJson } from "../synthesis.mjs";
import { sanitizeResearchQuery } from "./text.mjs";

export function summarizeEngineAnswers(result) {
	const summaries = {};
	for (const engine of Object.keys(result || {}).filter(
		(key) => !key.startsWith("_"),
	)) {
		const value = result?.[engine];
		if (!value) continue;
		summaries[engine] = value.error
			? { status: "error", error: String(value.error) }
			: {
					status: "ok",
					answer: trimText(value.answer || "", 1400),
					sources: Array.isArray(value.sources)
						? value.sources.slice(0, 5).map((s) => ({
								title: trimText(s.title || "", 160),
								url: s.url || "",
							}))
						: [],
				};
	}
	return summaries;
}

/**
 * Action-based research planning prompt.
 * Returns actions: { type: "search" | "fetchUrl", query?, url?, researchGoal? }
 */
export function buildResearchActionPrompt(
	query,
	breadth,
	learnings = [],
	gaps = [],
	usedUrls = [],
) {
	const gapSection =
		gaps.length > 0
			? `\nKnown knowledge gaps to target:\n${gaps.map((g) => `- ${g}`).join("\n")}`
			: "";
	const usedUrlSection =
		usedUrls.length > 0
			? `\nAlready fetched URLs (do not re-fetch):\n${usedUrls.map((u) => `- ${u}`).join("\n")}`
			: "";

	return [
		"You are planning web research actions for a multi-engine search agent.",
		"You can plan two types of actions:",
		'  - "search": run a multi-engine SERP search query',
		'  - "fetchUrl": directly fetch a specific URL (docs page, GitHub repo, specification, etc.)',
		'Prefer "fetchUrl" when a specific primary source URL is known or obvious.',
		'Use "search" for broad discovery or when specific URLs are unknown.',
		`Return at most ${breadth} actions.`,
		"Avoid near-duplicate search queries and already-fetched URLs.",
		"",
		`User topic: ${query}`,
		learnings.length
			? `\nPrior learnings to build on:\n${learnings.map((l) => `- ${l}`).join("\n")}`
			: "",
		gapSection,
		usedUrlSection,
		"",
		"Respond ONLY with JSON wrapped in BEGIN_JSON / END_JSON markers:",
		"BEGIN_JSON",
		JSON.stringify(
			{
				actions: [
					{
						type: "search",
						query: "specific search query",
						researchGoal: "what this action should clarify",
					},
					{
						type: "fetchUrl",
						url: "https://example.com/docs/relevant-page",
						researchGoal: "extract specific information from this page",
					},
				],
			},
			null,
			2,
		),
		"END_JSON",
	].join("\n");
}

/**
 * Validate and normalize a single research action.
 */
export function validateAction(action) {
	if (!action || typeof action !== "object") return null;
	const type = action.type;
	const researchGoal = trimText(action.researchGoal || "", 320);

	if (type === "search") {
		if (action.query == null) return null;
		const query = sanitizeResearchQuery(action.query);
		return query ? { type: "search", query, researchGoal } : null;
	}
	if (type === "fetchUrl") {
		if (action.url == null) return null;
		const url = normalizeUrl(action.url);
		return url ? { type: "fetchUrl", url, researchGoal } : null;
	}
	return null;
}

/**
 * Execute a research action. Returns { ok, result?, error?, sources?, fetchResult? }
 */
export async function executeResearchAction(
	action,
	{ locale = null, short = true, usedQueries, usedUrls, maxChars = 8000 } = {},
) {
	if (action.type === "search") {
		const normalizedQuery = sanitizeResearchQuery(action.query).toLowerCase();
		usedQueries.add(normalizedQuery);

		try {
			const result = await runChildSearch(action.query, {
				locale,
				short,
			});
			const sources = buildSourceRegistry(result, action.query);
			return {
				ok: true,
				action,
				result,
				sources,
			};
		} catch (error) {
			return {
				ok: false,
				action,
				error: error.message,
				sources: [],
			};
		}
	}

	if (action.type === "fetchUrl") {
		const normalizedUrl = normalizeUrl(action.url);
		if (usedUrls.has(normalizedUrl)) {
			return {
				ok: false,
				action,
				error: `URL already fetched: ${normalizedUrl}`,
				sources: [],
			};
		}

		try {
			const fetchResult = await fetchSingleResearchSource(normalizedUrl, maxChars);
			usedUrls.add(normalizedUrl);

			// Build a source entry from the fetch result
			const domain = getDomainFromUrl(normalizedUrl);
			const source = {
				id: "",
				canonicalUrl: fetchResult.finalUrl || normalizedUrl,
				displayUrl: fetchResult.url || normalizedUrl,
				domain,
				title: fetchResult.title || normalizedUrl,
				engines: ["fetch"],
				engineCount: 1,
				perEngine: {},
				sourceType: classifySourceType(
					domain,
					fetchResult.title || "",
					fetchResult.finalUrl || normalizedUrl,
				),
				isOfficial: false,
				smartScore: 0,
				fetch: {
					attempted: true,
					ok: !fetchResult.error && (fetchResult.contentChars || 0) > 100,
					status: fetchResult.status || null,
					finalUrl: fetchResult.finalUrl || normalizedUrl,
					content: fetchResult.content || "",
					contentChars: fetchResult.contentChars || 0,
					snippet: fetchResult.snippet || "",
					error: fetchResult.error || "",
				},
			};

			return {
				ok: true,
				action,
				result: null,
				sources: [source],
				fetchResult: {
					id: source.id,
					url: normalizedUrl,
					finalUrl: fetchResult.finalUrl || normalizedUrl,
					title: fetchResult.title || "",
					content: fetchResult.content || "",
					contentChars: fetchResult.contentChars || 0,
					snippet: fetchResult.snippet || "",
					status: fetchResult.status || null,
					error: fetchResult.error || "",
					source: fetchResult.source || "http",
					duration: fetchResult.duration || 0,
				},
			};
		} catch (error) {
			return {
				ok: false,
				action,
				error: error.message,
				sources: [],
			};
		}
	}

	return {
		ok: false,
		action,
		error: `Unknown action type: ${action.type}`,
		sources: [],
	};
}

async function fetchSingleResearchSource(url, maxChars) {
	const { fetchSourceContent } = await import("../fetch-source.mjs");
	return await fetchSourceContent(url, maxChars);
}

function getDomainFromUrl(rawUrl) {
	try {
		const domain = new URL(rawUrl).hostname.toLowerCase();
		return domain.replace(/^www\./, "");
	} catch {
		return "";
	}
}

/**
 * Normalize a GitHub root/tree URL into specific fetchable pages.
 * Expands github.com/owner/repo into [README, CONTRIBUTING, CHANGELOG, key files].
 */
export async function normalizeGitHubFetchActions(actions, usedUrls) {
	const normalized = [];
	const { parseGitHubUrl } = await import("../../github.mjs");

	for (const action of actions) {
		if (action.type !== "fetchUrl") {
			normalized.push(action);
			continue;
		}

		const parsed = parseGitHubUrl(action.url);
		if (!parsed || parsed.type !== "root") {
			normalized.push(action);
			continue;
		}

		const { owner, repo } = parsed;
		const base = `https://github.com/${owner}/${repo}`;

		// Check if we already fetched the root
		if (usedUrls.has(base)) {
			continue;
		}

		// Expand into specific fetch targets (limit to avoid overwhelming)
		const targets = [
			base, // root (gets README + tree)
		];

		// Add docs/CONTRIBUTING/CHANGELOG if they exist in the tree
		const candidatePaths = [
			`${base}/blob/main/CONTRIBUTING.md`,
			`${base}/blob/master/CONTRIBUTING.md`,
			`${base}/blob/main/CHANGELOG.md`,
			`${base}/blob/master/CHANGELOG.md`,
			`${base}/blob/main/docs/README.md`,
		];

		// Only add a few supplemental targets to avoid excessive fetches
		for (const candidate of candidatePaths) {
			if (targets.length >= 3) break;
			if (!usedUrls.has(candidate)) {
				targets.push(candidate);
			}
		}

		for (const url of targets) {
			normalized.push({
				type: "fetchUrl",
				url,
				researchGoal:
					action.researchGoal || `Fetch GitHub content for ${owner}/${repo}`,
			});
		}
	}

	return normalized;
}

/**
 * Parse action plan from Gemini response into validated actions.
 */
export function parseActionPlan(rawJson, breadth) {
	const parsed = parseStructuredJson(rawJson?.answer || "") || {};
	const rawActions = Array.isArray(parsed?.actions) ? parsed.actions : [];
	const actions = [];

	for (const item of rawActions) {
		const action = validateAction(item);
		if (action && actions.length < breadth) {
			actions.push(action);
		}
	}

	return actions;
}

/**
 * Backward-compatible: convert old query-only plan to action list.
 */
export function queriesToActions(queries) {
	return (queries || [])
		.map((q) => ({
			type: "search",
			query: typeof q === "string" ? q : q.query,
			researchGoal: typeof q === "string" ? "" : q.researchGoal || "",
		}))
		.filter((a) => a.query);
}

/**
 * Pick direct-fetch targets from known academic source domains (arXiv,
 * semanticscholar.org, DOI redirect). Returns the canonical URL plus a
 * short label for the researchGoal. Filters out anything already fetched.
 */
export function pickAcademicFetchTargets(combinedSources, usedUrls) {
	if (!Array.isArray(combinedSources) || combinedSources.length === 0) return [];
	const ACADEMIC_HOSTS = ["arxiv.org", "semanticscholar.org", "doi.org"];
	const seen = new Set();
	const targets = [];
	for (const source of combinedSources) {
		const url = source?.canonicalUrl || source?.finalUrl || source?.url || "";
		if (!url) continue;
		let domain = "";
		try {
			domain = new URL(url).hostname.toLowerCase().replace(/^www\./, "");
		} catch {
			continue;
		}
		if (!ACADEMIC_HOSTS.some((h) => domain === h || domain.endsWith(`.${h}`))) {
			continue;
		}
		if (usedUrls.has(url) || seen.has(url)) continue;
		seen.add(url);
		// Prefer the HTML/abs page over PDF for direct fetch — the source
		// fetcher handles both, but the HTML page gives the synthesizer
		// readable text + abstract immediately.
		const htmlUrl = url.includes("/pdf/")
			? url.replace(/\/pdf\//, "/html/").replace(/\.pdf$/i, "")
			: url;
		targets.push({
			url: htmlUrl,
			label: source?.title || source?.id || domain,
		});
	}
	return targets.slice(0, 2);
}
