// src/search/research/evidence.mjs — The sources a run has read, and what it learned from them.

import { computeCompositeScore, normalizeUrl, trimText } from "../sources.mjs";
import { runGeminiPrompt } from "../synthesis-runner.mjs";
import { parseGeminiJson, tokenSet, uniqueStrings } from "./text.mjs";

// Keep Gemini evidence/learning input below its composer cap.
const MAX_PROMPT_CHARS = 28000;

function sourceKey(source) {
	return (
		normalizeUrl(source?.finalUrl || source?.canonicalUrl || source?.url || "") ||
		source?.id ||
		""
	);
}

function normalizeEvidenceExtractions(payload, fetchedSources) {
	const raw = Array.isArray(payload?.extractions) ? payload.extractions : [];
	const byUrl = new Map();
	const byId = new Map();
	for (const source of fetchedSources || []) {
		if (source?.id) byId.set(String(source.id), source);
		const key = sourceKey(source);
		if (key) byUrl.set(key, source);
	}
	return raw
		.map((item) => {
			const source =
				byId.get(String(item?.sourceId || "")) ||
				byUrl.get(normalizeUrl(item?.url || "") || "");
			const sourceId = String(item?.sourceId || source?.id || "");
			const url = normalizeUrl(item?.url || source?.finalUrl || source?.url || "");
			const answers = Array.isArray(item?.answers)
				? item.answers
						.map((answer) => ({
							id: String(answer?.id || ""),
							evidence: trimText(answer?.evidence || "", 500),
							sourceIds: [sourceId].filter(Boolean),
						}))
						.filter((answer) => answer.id)
				: [];
			return {
				sourceId,
				url,
				title: source?.title || item?.title || "",
				rational: trimText(item?.rational || "", 700),
				evidence: trimText(item?.evidence || "", 1600),
				summary: trimText(item?.summary || "", 700),
				answers,
				newQuestions: uniqueStrings(item?.newQuestions || [], 6),
			};
		})
		.filter((item) => item.sourceId || item.url || item.summary || item.evidence);
}

function buildEvidenceExtractionPrompt(
	originalQuery,
	questions,
	fetchedSources,
	alreadyExtracted = new Set(),
) {
	const openQuestions = (questions || [])
		.filter((q) => q.status !== "closed")
		.slice(0, 12)
		.map((q) => ({ id: q.id, question: q.question }));
	const sourceSnippets = (fetchedSources || [])
		.filter((source) => source?.content || source?.snippet)
		.filter((source) => !alreadyExtracted.has(sourceKey(source)))
		.slice(0, 6)
		.map((source, index) => ({
			id: source.id || `F${index + 1}`,
			title: source.title || "",
			url: source.finalUrl || source.url || source.canonicalUrl || "",
			content: trimText(source.content || source.snippet || "", 5000),
		}));

	return [
		"You are doing goal-based evidence extraction for an iterative research run.",
		"For each source, extract only information that helps answer the open questions.",
		"Use original wording/details where useful. Do not invent answers; leave questions open if evidence is insufficient.",
		"If a source answers one or more tracked questions, identify those question IDs explicitly.",
		"Also propose genuinely new sub-questions discovered from the evidence.",
		"",
		`Original research question: ${originalQuery}`,
		`Open question ledger: ${JSON.stringify(openQuestions, null, 2)}`,
		`Fetched sources: ${JSON.stringify(sourceSnippets, null, 2)}`,
		"",
		"Respond ONLY with JSON wrapped in BEGIN_JSON / END_JSON markers:",
		"BEGIN_JSON",
		JSON.stringify(
			{
				extractions: [
					{
						sourceId: "S1",
						url: "https://example.com/source",
						rational: "why this source matters for the goal",
						evidence:
							"specific quoted/paraphrased evidence with numbers, dates, caveats",
						summary: "concise contribution to the research question",
						answers: [
							{
								id: "Q1",
								evidence: "brief evidence that closes the question",
							},
						],
						newQuestions: ["new sub-question raised by this source"],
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
 * Single-pass evidence extraction (used by the non-iterative "simple"
 * research mode in simple-research.mjs, which has no separate learning
 * phase to merge this with). The iterative round flow in runResearchMode
 * uses the merged extractEvidenceAndLearnings below instead.
 */
export async function extractEvidenceFromSources({
	query,
	questions,
	fetchedSources,
	extractedSourceKeys,
}) {
	const pending = (fetchedSources || []).filter(
		(source) =>
			(source?.content || source?.snippet) &&
			!extractedSourceKeys.has(sourceKey(source)),
	);
	if (pending.length === 0) return { evidence: [], error: "" };
	try {
		const raw = await runGeminiPrompt(
			buildEvidenceExtractionPrompt(
				query,
				questions,
				pending,
				extractedSourceKeys,
			),
			{ timeoutMs: 120000 },
		);
		const parsed = parseGeminiJson(raw, { extractions: [] });
		const evidence = normalizeEvidenceExtractions(parsed, pending);
		for (const source of pending) {
			const key = sourceKey(source);
			if (key) extractedSourceKeys.add(key);
		}
		return { evidence, error: "" };
	} catch (error) {
		return { evidence: [], error: error.message || String(error) };
	}
}

/**
 * Merged evidence-extraction + learning-extraction prompt. Combines the two
 * prior sequential Gemini prompts (goal-based per-source evidence extraction
 * and compact round-learning extraction) into a single request/response so
 * an iterative research round only needs one browser round-trip for both,
 * instead of two. Field semantics/formats are unchanged from the two
 * originals; only source-snippet context is shared between the two "tasks"
 * embedded in the same prompt.
 */
function buildEvidenceAndLearningPrompt(
	originalQuery,
	questions,
	roundQueries,
	searchSummaries,
	pendingSources,
	fetchedSources,
	evidenceItems = [],
) {
	const openQuestions = (questions || [])
		.filter((q) => q.status !== "closed")
		.slice(0, 12)
		.map((q) => ({ id: q.id, question: q.question }));
	const extractionSources = (pendingSources || []).filter(
		(source) => source?.content || source?.snippet,
	);
	const learningSources = (fetchedSources || []).filter(
		(source) => source?.content || source?.snippet,
	);

	const assemblePrompt = ({
		extractionCount,
		extractionLimit,
		learningCount,
		learningLimit,
	}) => {
		const extractionSourceSnippets = extractionSources
			.slice(0, extractionCount)
			.map((source, index) => ({
				id: source.id || `F${index + 1}`,
				title: source.title || "",
				url: source.finalUrl || source.url || source.canonicalUrl || "",
				content: trimText(source.content || source.snippet || "", extractionLimit),
			}));
		const learningSourceSnippets = learningSources
			.slice(0, learningCount)
			.map((source, index) => ({
				id: `F${index + 1}`,
				title: source.title || "",
				url: source.finalUrl || source.url || "",
				snippet: trimText(source.content || source.snippet || "", learningLimit),
			}));

		return [
			"You are doing two combined research tasks for one round of an iterative research run. Perform BOTH tasks and return a single combined JSON object.",
			"",
			"TASK A — Goal-based evidence extraction:",
			"For each source under 'Sources for evidence extraction', extract only information that helps answer the open questions.",
			"Use original wording/details where useful. Do not invent answers; leave questions open if evidence is insufficient.",
			"If a source answers one or more tracked questions, identify those question IDs explicitly.",
			"Also propose genuinely new sub-questions discovered from the evidence.",
			"",
			"TASK B — Compact research-state learning extraction:",
			"Using the round queries, question ledger, extracted source evidence, engine summaries, and fetched source snippets below, create dense, non-overlapping learnings with exact names, numbers, dates, limitations, and caveats where available.",
			"Also propose follow-up search queries that would most improve confidence or fill gaps.",
			"",
			`Original research question: ${originalQuery}`,
			`Open question ledger: ${JSON.stringify(openQuestions)}`,
			`Round queries: ${JSON.stringify(roundQueries)}`,
			`Question ledger: ${JSON.stringify(questions)}`,
			`Extracted source evidence so far: ${JSON.stringify(evidenceItems.slice(-12))}`,
			`Engine summaries: ${JSON.stringify(searchSummaries)}`,
			`Sources for evidence extraction (Task A): ${JSON.stringify(extractionSourceSnippets)}`,
			`Fetched source snippets (Task B context): ${JSON.stringify(learningSourceSnippets)}`,
			"",
			"Respond ONLY with JSON wrapped in BEGIN_JSON / END_JSON markers, combining both tasks into one object:",
			"BEGIN_JSON",
			JSON.stringify(
				{
					extractions: [
						{
							sourceId: "S1",
							url: "https://example.com/source",
							rational: "why this source matters for the goal",
							evidence:
								"specific quoted/paraphrased evidence with numbers, dates, caveats",
							summary: "concise contribution to the research question",
							answers: [
								{
									id: "Q1",
									evidence: "brief evidence that closes the question",
								},
							],
							newQuestions: ["new sub-question raised by this source"],
						},
					],
					learnings: ["concise, information-dense learning"],
					answeredQuestions: [
						{
							id: "Q1",
							evidence: "brief evidence that closes this question",
							sourceIds: ["S1"],
						},
					],
					newQuestions: ["new sub-question discovered from the evidence"],
					followUpQueries: ["specific next search query"],
					gaps: ["important uncertainty or missing evidence"],
				},
				null,
				2,
			),
			"END_JSON",
		].join("\n");
	};

	let extractionCount = Math.min(4, extractionSources.length);
	let extractionLimit = 3000;
	let learningCount = Math.min(6, learningSources.length);
	let learningLimit = 2000;
	let prompt = assemblePrompt({
		extractionCount,
		extractionLimit,
		learningCount,
		learningLimit,
	});
	let trimmedToFit = false;
	const minimumSourceChars = 600;

	while (prompt.length > MAX_PROMPT_CHARS) {
		if (
			extractionLimit > minimumSourceChars ||
			learningLimit > minimumSourceChars
		) {
			extractionLimit = Math.max(
				minimumSourceChars,
				Math.floor(extractionLimit / 2),
			);
			learningLimit = Math.max(minimumSourceChars, Math.floor(learningLimit / 2));
		} else if (learningCount > 1) {
			learningCount -= 1;
		} else if (extractionCount > 1) {
			extractionCount -= 1;
		} else if (extractionLimit > 1 || learningLimit > 1) {
			extractionLimit = Math.max(1, Math.floor(extractionLimit / 2));
			learningLimit = Math.max(1, Math.floor(learningLimit / 2));
		} else {
			throw new Error(
				`[greedysearch] evidence/learning prompt exceeds Gemini input cap after source trimming: ${prompt.length} chars`,
			);
		}
		trimmedToFit = true;
		prompt = assemblePrompt({
			extractionCount,
			extractionLimit,
			learningCount,
			learningLimit,
		});
	}

	if (trimmedToFit) {
		console.error(
			`[greedysearch] evidence/learning prompt trimmed to fit Gemini input cap: ${prompt.length} chars`,
		);
	}
	return prompt;
}

/**
 * Run the merged evidence + learning extraction prompt once per round and
 * split the parsed result back into the two shapes downstream code expects:
 * an evidence-extraction result ({ evidence, error }) and a learning
 * payload/error pair, matching what `extractEvidenceFromSources` and the
 * old standalone learning-extraction call used to return separately.
 */
export async function extractEvidenceAndLearnings({
	query,
	questions,
	fetchedSources,
	extractedSourceKeys,
	roundQueries,
	searchSummaries,
	evidenceItems = [],
}) {
	const pending = (fetchedSources || []).filter(
		(source) =>
			(source?.content || source?.snippet) &&
			!extractedSourceKeys.has(sourceKey(source)),
	);
	let evidence = [];
	let evidenceError = "";
	let learningPayload = { learnings: [], followUpQueries: [], gaps: [] };
	let learningError = "";
	try {
		const raw = await runGeminiPrompt(
			buildEvidenceAndLearningPrompt(
				query,
				questions,
				roundQueries,
				searchSummaries,
				pending,
				fetchedSources,
				evidenceItems,
			),
			{ timeoutMs: 180000 },
		);
		const parsed = parseGeminiJson(raw, {});
		evidence = normalizeEvidenceExtractions(parsed, pending);
		for (const source of pending) {
			const key = sourceKey(source);
			if (key) extractedSourceKeys.add(key);
		}
		learningPayload = { ...learningPayload, ...parsed };
	} catch (error) {
		const message = error.message || String(error);
		evidenceError = message;
		learningError = message;
	}
	return { evidence, evidenceError, learningPayload, learningError };
}

export function dedupeSources(sourceLists) {
	const seen = new Map();
	const usedIds = new Set();
	// The first list is the accumulated registry. Its canonical URL -> S#
	// assignments are durable because earlier evidence and learnings already
	// reference them. Re-sorting may change display order, never source identity.
	for (const [listIndex, sources] of sourceLists.entries()) {
		for (const source of sources) {
			const canonicalUrl = normalizeUrl(source.canonicalUrl || source.url);
			if (!canonicalUrl) continue;
			const existing = seen.get(canonicalUrl);
			if (!existing) {
				const candidateId = listIndex === 0 ? String(source.id || "") : "";
				const id =
					/^S\d+$/.test(candidateId) && !usedIds.has(candidateId)
						? candidateId
						: "";
				if (id) usedIds.add(id);
				seen.set(canonicalUrl, { ...source, id, canonicalUrl });
				continue;
			}
			existing.engines = [
				...new Set([...(existing.engines || []), ...(source.engines || [])]),
			];
			existing.engineCount = existing.engines.length;
			existing.smartScore = Math.max(
				existing.smartScore || 0,
				source.smartScore || 0,
			);
		}
	}

	let nextId = 1;
	return Array.from(seen.values())
		.sort((a, b) => {
			const diff = computeCompositeScore(b) - computeCompositeScore(a);
			if (diff !== 0) return diff;
			return (a.domain || "").localeCompare(b.domain || "");
		})
		.slice(0, 12)
		.map((source) => {
			if (source.id) return source;
			while (usedIds.has(`S${nextId}`)) nextId += 1;
			const id = `S${nextId}`;
			usedIds.add(id);
			nextId += 1;
			return { ...source, id };
		});
}

export function annotateFetchedSourcesWithIds(fetchedSources, sources) {
	const byUrl = new Map();
	for (const source of sources || []) {
		const key = normalizeUrl(
			source?.canonicalUrl || source?.finalUrl || source?.url,
		);
		if (key && source?.id) byUrl.set(key, source.id);
	}
	return (fetchedSources || []).map((source, index) => {
		const key = normalizeUrl(
			source?.finalUrl || source?.canonicalUrl || source?.url,
		);
		return {
			...source,
			id: source?.id || byUrl.get(key) || `F${index + 1}`,
		};
	});
}

export function dedupeFetchedSources(sources) {
	const byUrl = new Map();
	for (const source of sources) {
		// S# belongs to the source registry and can arrive stale from a child;
		// distinct pages must never overwrite one another because their IDs collide.
		const key =
			normalizeUrl(source?.finalUrl || source?.canonicalUrl || source?.url || "") ||
			source?.id;
		if (!key) continue;
		const existing = byUrl.get(key);
		if (!existing || (source.contentChars || 0) > (existing.contentChars || 0)) {
			byUrl.set(key, source);
		}
	}

	// Memoize token info per source so we don't re-tokenize the same 4KB slice
	// on every pair comparison across rounds.
	const tokenInfo = new Map();
	function getTokenInfo(source) {
		let info = tokenInfo.get(source);
		if (!info) {
			const content = String(source.content || source.snippet || "");
			info = {
				length: content.length,
				tokens: tokenSet(content.slice(0, 4000)),
			};
			tokenInfo.set(source, info);
		}
		return info;
	}

	function jaccardSetSimilarity(a, b) {
		let intersection = 0;
		const smaller = a.size <= b.size ? a : b;
		const larger = a.size <= b.size ? b : a;
		for (const t of smaller) {
			if (larger.has(t)) intersection++;
		}
		const union = a.size + b.size - intersection;
		if (union === 0) return 1;
		return intersection / union;
	}

	const out = [];
	for (const source of byUrl.values()) {
		const sourceInfo = getTokenInfo(source);
		const duplicateIndex = out.findIndex((existing) => {
			const existingInfo = tokenInfo.get(existing);
			if (sourceInfo.length < 400 || existingInfo.length < 400) {
				return false;
			}
			return jaccardSetSimilarity(sourceInfo.tokens, existingInfo.tokens) >= 0.9;
		});
		if (duplicateIndex === -1) {
			out.push(source);
			continue;
		}
		if ((source.contentChars || 0) > (out[duplicateIndex].contentChars || 0)) {
			out[duplicateIndex] = source;
		}
	}
	return out;
}
