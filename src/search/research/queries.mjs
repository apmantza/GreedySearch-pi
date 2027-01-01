// src/search/research/queries.mjs — Which queries a round asks: its options, duplicates, and what to ask next.

import { trimText } from "../sources.mjs";
import { runGeminiPrompt } from "../synthesis-runner.mjs";
import {
	jaccardSimilarity,
	parseGeminiJson,
	sanitizeResearchQuery,
} from "./text.mjs";

export function clampResearchOptions({
	breadth = 3,
	iterations = 2,
	maxSources,
}) {
	const safeBreadth = clampInt(breadth, 1, 5, 3);
	const safeIterations = clampInt(iterations, 1, 3, 2);
	const safeMaxSources = clampInt(
		maxSources ?? Math.max(5, safeBreadth * safeIterations * 2),
		3,
		12,
		8,
	);
	return {
		breadth: safeBreadth,
		iterations: safeIterations,
		maxSources: safeMaxSources,
	};
}

function clampInt(value, min, max, fallback) {
	const n = Number.parseInt(String(value ?? ""), 10);
	if (!Number.isFinite(n)) return fallback;
	return Math.min(max, Math.max(min, n));
}

export function normalizeResearchQueries(
	plan,
	originalQuery,
	breadth,
	{ expand = true, includeOriginal = true, exclude = [] } = {},
) {
	const rawQueries = Array.isArray(plan?.queries) ? plan.queries : [];
	const queries = [];
	const excluded = new Set(
		[...exclude].map((item) => sanitizeResearchQuery(item).toLowerCase()),
	);
	for (const item of rawQueries) {
		const query = typeof item === "string" ? item : item?.query;
		const researchGoal = typeof item === "string" ? "" : item?.researchGoal || "";
		addResearchQuery(queries, query, researchGoal, { exclude: excluded });
	}

	if (includeOriginal) {
		addResearchQuery(queries, originalQuery, "Original user query", {
			prepend: true,
			exclude: excluded,
		});
	}

	if (expand) {
		const expansionQueries = [
			{
				query: `${originalQuery} official docs GitHub`,
				researchGoal:
					"Find primary project docs, repository details, and maintainer claims.",
			},
			{
				query: `${originalQuery} benchmarks limitations compatibility`,
				researchGoal:
					"Validate performance claims and uncover unsupported APIs or caveats.",
			},
			{
				query: `${originalQuery} alternatives comparison production use cases`,
				researchGoal:
					"Compare against conventional headless browsers and identify when to choose it.",
			},
			{
				query: `${originalQuery} anti bot detection Cloudflare screenshots visual rendering`,
				researchGoal:
					"Check automation risks, rendering gaps, screenshots, and bot-detection behavior.",
			},
		];
		for (const item of expansionQueries) {
			if (queries.length >= breadth) break;
			addResearchQuery(queries, item.query, item.researchGoal, {
				exclude: excluded,
			});
		}
	}

	return queries.slice(0, breadth);
}

function addResearchQuery(
	queries,
	query,
	researchGoal = "",
	{ prepend = false, exclude = new Set() } = {},
) {
	if (!query || typeof query !== "string") return;
	const clean = sanitizeResearchQuery(query);
	if (
		!clean ||
		exclude.has(clean.toLowerCase()) ||
		queries.some((q) => q.query.toLowerCase() === clean.toLowerCase())
	) {
		return;
	}
	const item = { query: clean, researchGoal: trimText(researchGoal, 320) };
	if (prepend) queries.unshift(item);
	else queries.push(item);
}

/**
 * Check if a query is a duplicate or near-duplicate of already-used queries.
 * Returns true if the query should be rejected.
 */
export function isDuplicateQuery(
	query,
	usedQueries,
	{ threshold = 0.75, roundIndex = 0, originalQuery = null } = {},
) {
	const normalized = sanitizeResearchQuery(query).toLowerCase();

	// Exact duplicate check
	if (usedQueries.has(normalized)) return true;

	// Reject the original query after round 1
	if (
		originalQuery &&
		roundIndex > 0 &&
		normalized === sanitizeResearchQuery(originalQuery).toLowerCase()
	) {
		return true;
	}

	// Near-duplicate check via Jaccard similarity
	for (const used of usedQueries) {
		if (jaccardSimilarity(normalized, used) >= threshold) {
			return true;
		}
	}

	return false;
}

/**
 * Evaluate research quality using Gemini and return structured assessment.
 */
function buildQualityEvaluationPrompt(
	originalQuery,
	rounds,
	allLearnings,
	allGaps,
) {
	const roundSummaries = rounds.map((round) => ({
		queries: round.queries?.map((q) => q.query || "") || [],
		learnings: round.learnings || [],
		gaps: round.gaps || [],
	}));

	return [
		"You are evaluating the quality of an iterative research run.",
		"Assess coverage across: official sources, limitations/risks, benchmarks/performance, production usage, and counter-evidence.",
		"Score each dimension 0-10. Overall score 0-10.",
		"Identify remaining knowledge gaps.",
		"Propose targeted next actions (search queries or direct URL fetches) that would most improve the research.",
		"Decide whether to continue or stop.",
		"terminationReason must be one of: quality_threshold | max_rounds | no_novel_actions | insufficient_evidence.",
		"",
		`Original research question: ${originalQuery}`,
		`Rounds completed: ${JSON.stringify(roundSummaries, null, 2)}`,
		`Accumulated learnings: ${JSON.stringify(allLearnings.slice(0, 12), null, 2)}`,
		`Known gaps: ${JSON.stringify(allGaps.slice(0, 8), null, 2)}`,
		"",
		"Respond ONLY with JSON wrapped in BEGIN_JSON / END_JSON markers:",
		"BEGIN_JSON",
		JSON.stringify(
			{
				score: 7.5,
				coverage: {
					officialSources: 8,
					limitations: 5,
					benchmarks: 7,
					productionUseCases: 6,
					counterEvidence: 4,
				},
				knowledgeGaps: ["specific gap or missing evidence"],
				shouldContinue: true,
				terminationReason: "quality_threshold",
				nextActions: [
					{ type: "search", query: "targeted search query" },
					{ type: "fetchUrl", url: "https://example.com/primary-doc" },
				],
			},
			null,
			2,
		),
		"END_JSON",
	].join("\n");
}

/**
 * Generate fallback queries based on identified gaps when the planner produces insufficient novel actions.
 */
export function buildFallbackQueriesFromGaps(
	gaps,
	originalQuery,
	usedQueries,
	nextBreadth,
	roundIndex,
) {
	const fallbacks = [];
	const angles = [
		{
			template: (gap) => `${gap} official documentation`,
			label: "official docs",
		},
		{
			template: (gap) => `${gap} GitHub issues discussions`,
			label: "community signals",
		},
		{
			template: (gap) => `${gap} benchmarks performance comparison`,
			label: "benchmarks",
		},
		{
			template: (gap) => `${gap} limitations risks caveats`,
			label: "limitations",
		},
		{
			template: (gap) => `${gap} production deployment experience`,
			label: "production usage",
		},
		{
			template: (gap) => `${originalQuery} ${gap} counter evidence`,
			label: "counter-evidence",
		},
	];

	for (let i = 0; i < gaps.length && fallbacks.length < nextBreadth; i++) {
		const gap = gaps[i];
		const angle = angles[i % angles.length];
		const candidate = angle.template(gap);
		if (!isDuplicateQuery(candidate, usedQueries, { roundIndex })) {
			fallbacks.push({
				query: candidate,
				researchGoal: `Gap-driven: ${gap} (${angle.label})`,
			});
		}
	}

	return fallbacks;
}

export async function evaluateResearchQuality(
	originalQuery,
	rounds,
	allLearnings,
	allGaps,
	qualityHistory,
) {
	try {
		const rawEvaluation = await runGeminiPrompt(
			buildQualityEvaluationPrompt(originalQuery, rounds, allLearnings, allGaps),
			{ timeoutMs: 120000 },
		);
		const evaluation = parseGeminiJson(rawEvaluation, {});

		// Normalize score
		const score =
			typeof evaluation.score === "number"
				? Math.min(10, Math.max(0, evaluation.score))
				: qualityHistory.length > 0
					? qualityHistory[qualityHistory.length - 1]
					: 5;

		const gaps = Array.isArray(evaluation.knowledgeGaps)
			? evaluation.knowledgeGaps
					.map((g) => String(g))
					.filter(Boolean)
					.slice(0, 6)
			: [];

		const nextActions = Array.isArray(evaluation.nextActions)
			? evaluation.nextActions.slice(0, 5)
			: [];

		const shouldContinue =
			typeof evaluation.shouldContinue === "boolean"
				? evaluation.shouldContinue
				: score < 8;

		const terminationReason = evaluation.terminationReason || null;

		return {
			score,
			coverage: evaluation.coverage || {},
			knowledgeGaps: gaps,
			shouldContinue,
			nextActions,
			terminationReason:
				terminationReason || (score >= 8.5 ? "quality_threshold" : null),
			evaluationError: "",
		};
	} catch (error) {
		process.stderr.write(
			`[greedysearch] Quality evaluation failed: ${error.message}\n`,
		);
		return {
			score:
				qualityHistory.length > 0 ? qualityHistory[qualityHistory.length - 1] : 5,
			coverage: {},
			knowledgeGaps: [],
			shouldContinue: true,
			nextActions: [],
			terminationReason: null,
			evaluationError: error.message,
		};
	}
}
