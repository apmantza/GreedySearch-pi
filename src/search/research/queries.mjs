// src/search/research/queries.mjs — Which queries a round asks: its options, duplicates, and what to ask next.

import { askForJson } from "../model-json.mjs";
import { runGeminiPrompt } from "../synthesis-runner.mjs";
import {
	jaccardSimilarity,
	log,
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

/** What to search for when Gemini has no plan. Any topic: they say nothing that only fits software, or medicine. */
export function fallbackActions(query, { withOriginal }) {
	const actions = [
		[`${query} evidence and primary sources`, "Find the sources that others rely on."],
		[`${query} limitations, risks and criticism`, "Find what speaks against it."],
		[`${query} compared with the alternatives`, "See it among its alternatives."],
		[`${query} latest developments`, "Find what has changed recently."],
	];
	if (withOriginal) actions.unshift([query, "Original user query"]);
	return actions.map(([text, researchGoal]) => ({
		type: "search",
		query: sanitizeResearchQuery(text),
		researchGoal,
	}));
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
		queries: round.actions.map((action) => action.query || action.url),
		learnings: round.learnings || [],
		gaps: round.gaps || [],
	}));

	return [
		"You are evaluating the quality of an iterative research run.",
		"Score 0-10 how well it answers the question: primary sources, evidence, limitations and risks, practice, and counter-evidence, each as far as it matters for this question.",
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
		askForJson({
			score: 7.5,
			knowledgeGaps: [
				"specific gap or missing evidence, clear to someone who has not seen the question",
			],
			shouldContinue: true,
			terminationReason: "quality_threshold",
			nextActions: [
				{ type: "search", query: "targeted search query" },
				{ type: "fetchUrl", url: "https://example.com/primary-source" },
			],
		}),
	].join("\n");
}

/** Searches for the gaps that no earlier query was about. */
export function gapActions(gaps, usedQueries, breadth) {
	return gaps
		.map((gap) => sanitizeResearchQuery(gap))
		.filter((query) => query && !isDuplicateQuery(query, usedQueries))
		.slice(0, breadth)
		.map((query) => ({ type: "search", query, researchGoal: "Open gap" }));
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
			knowledgeGaps: gaps,
			shouldContinue,
			nextActions,
			terminationReason:
				terminationReason || (score >= 8.5 ? "quality_threshold" : null),
			evaluationError: "",
		};
	} catch (error) {
		log(`Quality evaluation failed: ${error.message}`);
		return {
			score:
				qualityHistory.length > 0 ? qualityHistory[qualityHistory.length - 1] : 5,
			knowledgeGaps: [],
			shouldContinue: true,
			nextActions: [],
			terminationReason: null,
			evaluationError: error.message,
		};
	}
}
