// src/search/research/report.mjs — The prompts for the final report.

import { trimText } from "../sources.mjs";

export function buildFinalReportPrompt(
	originalQuery,
	rounds,
	sources,
	questions = [],
	evidenceItems = [],
) {
	const learnings = rounds.flatMap((round) => round.learnings || []);
	const gaps = rounds.flatMap((round) => round.gaps || []);
	const sourceRegistry = sources.slice(0, 12).map((source) => ({
		id: source.id,
		title: source.title,
		domain: source.domain,
		url: source.canonicalUrl,
		type: source.sourceType,
		engines: source.engines,
		fetch: source.fetch?.attempted
			? {
					ok: source.fetch.ok,
					snippet: trimText(source.fetch.snippet || "", 1200),
					publishedTime: source.fetch.publishedTime || "",
				}
			: undefined,
	}));

	return [
		"You are writing the final research report for an iterative deep-research run.",
		"Produce a thorough markdown report organized into clear sections.",
		"",
		"Use the learnings and source registry below. Every substantive claim MUST be backed by an [S1] citation.",
		'Where engines disagree, surface the conflicting claims explicitly in the "differences" array.',
		'Include a "Key Claims" structure that maps each distinct claim to its supporting source IDs.',
		"",
		"Report structure:",
		"1. ## Summary — A 2-4 sentence executive summary of findings",
		"2. ## Key Findings — The main findings, organized by theme or question, each with inline citations",
		"3. ## Areas of Disagreement — Where engines or sources conflict (if any)",
		"4. ## Limitations & Caveats — Important qualifiers, gaps, or uncertainties",
		"",
		`Original research question: ${originalQuery}`,
		`Learnings: ${JSON.stringify(learnings, null, 2)}`,
		`Known gaps/caveats: ${JSON.stringify(gaps, null, 2)}`,
		`Question ledger: ${JSON.stringify(questions, null, 2)}`,
		`Goal-based extracted evidence: ${JSON.stringify(evidenceItems.slice(-20), null, 2)}`,
		`Source registry: ${JSON.stringify(sourceRegistry, null, 2)}`,
		"",
		"Respond ONLY with JSON wrapped in BEGIN_JSON / END_JSON markers:",
		"BEGIN_JSON",
		JSON.stringify(
			{
				answer: "markdown report with sections and inline [S1] citations",
				agreement: {
					level: "high|medium|low|mixed|conflicting",
					summary: "one-sentence confidence summary",
				},
				differences: ["notable disagreement or conflict between sources"],
				caveats: ["important caveat or qualification"],
				claims: [
					{
						claim: "specific factual statement from the research",
						support: "strong|moderate|weak|conflicting",
						sourceIds: ["S1", "S2"],
					},
				],
				recommendedSources: ["S1", "S2"],
			},
			null,
			2,
		),
		"END_JSON",
	].join("\n");
}

/**
 * Build a synthesis prompt that derives the final report directly from
 * previously extracted evidence (no per-round learnings required). This is
 * used as a fallback when the regular final-report path returns no
 * structured learnings (for example when Gemini's input field rejected the
 * per-round learning prompt but the goal-based extraction step succeeded).
 */
export function buildSynthesisFromEvidencePrompt(
	originalQuery,
	sources = [],
	questions = [],
	evidenceItems = [],
) {
	const sourceRegistry = sources.slice(0, 12).map((source) => ({
		id: source.id,
		title: source.title,
		domain: source.domain,
		url: source.canonicalUrl,
		type: source.sourceType,
		engines: source.engines,
	}));
	const evidenceSlice = evidenceItems.slice(-20);
	const answerableQuestionIds = new Set();
	for (const item of evidenceSlice) {
		for (const ans of item.answers || []) {
			if (ans?.id) answerableQuestionIds.add(ans.id);
		}
	}
	const openQuestionSummary = (questions || [])
		.filter((q) => q.status !== "closed")
		.map((q) => ({ id: q.id, question: q.question }));

	return [
		"You are writing the final research report from goal-based extracted evidence.",
		"Per-round learnings were not produced, but the per-source evidence extraction step succeeded.",
		"Synthesize a thorough markdown report using ONLY the evidence below. Every substantive claim MUST be backed by an [S1] citation.",
		"",
		"Report structure:",
		"1. ## Summary — A 2-4 sentence executive summary of findings",
		"2. ## Key Findings — The main findings, organized by theme or question, each with inline citations",
		"3. ## Limitations & Caveats — Important qualifiers, gaps, or uncertainties",
		"",
		`Original research question: ${originalQuery}`,
		`Per-source extracted evidence: ${JSON.stringify(evidenceSlice, null, 2)}`,
		`Source registry: ${JSON.stringify(sourceRegistry, null, 2)}`,
		`Questions already answered by the evidence: ${JSON.stringify(Array.from(answerableQuestionIds))}`,
		`Questions still open after this evidence: ${JSON.stringify(openQuestionSummary)}`,
		"",
		"Respond ONLY with JSON wrapped in BEGIN_JSON / END_JSON markers:",
		"BEGIN_JSON",
		JSON.stringify(
			{
				answer: "markdown report with sections and inline [S1] citations",
				agreement: {
					level: "high|medium|low|mixed|conflicting",
					summary: "one-sentence confidence summary",
				},
				differences: ["notable disagreement or conflict between sources"],
				caveats: ["important caveat or qualification"],
				claims: [
					{
						claim: "specific factual statement supported by the evidence",
						support: "strong|moderate|weak|conflicting",
						sourceIds: ["S1", "S2"],
					},
				],
				recommendedSources: ["S1", "S2"],
			},
			null,
			2,
		),
		"END_JSON",
	].join("\n");
}
