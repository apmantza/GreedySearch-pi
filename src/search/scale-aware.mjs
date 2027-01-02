// src/search/scale-aware.mjs — How much research a question needs: how many
// searches a round, and how many rounds.

import { askForJson, parseStructuredJson } from "./model-json.mjs";
import { trimText } from "./sources.mjs";
import { runGeminiPrompt } from "./synthesis-runner.mjs";

const COMPLEXITY_PROMPT_TIMEOUT_MS = 30_000;

function clampInt(value, min, max, fallback) {
	const n = Number.parseInt(String(value ?? ""), 10);
	if (!Number.isFinite(n)) return fallback;
	return Math.min(max, Math.max(min, n));
}

/**
 * Classify a research query as simple, moderate, or complex.
 * Returns { complexity, reasoning, suggestedBreadth, suggestedIterations }.
 * A simple one is one search in one round.
 */
export async function classifyResearchComplexity(query) {
	const prompt = [
		"You are a research complexity classifier.",
		"Classify the following query by research complexity.",
		"",
		"- simple: A narrow factual question (what is X, define X, how does X work).",
		"  Answerable with 1-3 search queries and a short synthesis. No sub-questions.",
		"- moderate: A focused comparison, recent change, or best-practice lookup.",
		"  Needs 2-4 angles but stays within one domain.",
		"- complex: Multi-faceted survey, landscape analysis, or cross-domain investigation.",
		"  Benefits from parallel research directions and iterative deepening.",
		"",
		askForJson({
			complexity: "simple",
			reasoning: "narrow factual question",
			suggestedBreadth: 1,
			suggestedIterations: 1,
		}),
		"",
		"Query: " + query,
	].join("\n");

	try {
		const raw = await runGeminiPrompt(prompt, {
			timeoutMs: COMPLEXITY_PROMPT_TIMEOUT_MS,
		});
		const parsed = parseStructuredJson(raw?.answer || "") || {};
		const complexity = ["simple", "moderate", "complex"].includes(
			parsed.complexity,
		)
			? parsed.complexity
			: "moderate";
		const isSimple = complexity === "simple";
		return {
			complexity,
			reasoning: trimText(parsed.reasoning || "", 200),
			suggestedBreadth: isSimple ? 1 : clampInt(parsed.suggestedBreadth, 1, 5, 3),
			suggestedIterations: isSimple
				? 1
				: clampInt(parsed.suggestedIterations, 1, 3, 2),
		};
	} catch (error) {
		process.stderr.write(
			`[greedysearch] Complexity classification failed, defaulting to moderate: ${error.message}\n`,
		);
		return {
			complexity: "moderate",
			reasoning: "classification failed",
			suggestedBreadth: 3,
			suggestedIterations: 2,
		};
	}
}
