// src/search/research/questions.mjs — The ledger of open questions, and whether a run has done enough.

import { trimText } from "../sources.mjs";
import {
	jaccardSimilarity,
	sanitizeResearchQuery,
	uniqueStrings,
} from "./text.mjs";

export function computeResearchFloor({
	sources = [],
	fetchedSources = [],
	synthesis = {},
	citationAudit = null,
	gaps = [],
	questions = [],
	rounds = [],
	qualityScore = 0,
	qualityThreshold = 8.5,
	maxSources = 8,
	requireCitations = true,
	requireQuestions = true,
} = {}) {
	const fetchedOk = fetchedSources.filter(
		(source) =>
			source?.fetch?.ok ||
			(source?.contentChars || 0) > 100 ||
			String(source?.content || "").length > 100,
	);
	const primarySources = sources.filter((source) =>
		["official-docs", "repo", "maintainer-blog", "academic"].includes(
			String(source?.sourceType || ""),
		),
	);
	const claims = Array.isArray(synthesis?.claims) ? synthesis.claims : [];
	const citedCount = citationAudit ? citationAudit.cited?.length || 0 : 0;
	const questionStats = questionProgress(questions);
	// Follow-up questions discovered during a run are useful handoff gaps, not a
	// reason to fail a short research run forever. The deterministic floor only
	// requires the original/root questions to close; newly-created questions stay
	// visible in STATUS.md and `gaps` for deeper follow-up rounds.
	const requiredQuestions = (questions || []).filter(
		(q) => !q.createdRound || q.reason === "Original research question",
	);
	const requiredQuestionStats = questionProgress(requiredQuestions);
	// Scale the minimum fetched sources by the number of rounds. The
	// simple research path runs 1 round with fewer sources, so requiring
	// 2-4 sources would be too strict. Iterative research (2+ rounds)
	// gets the full minFetched requirement.
	const roundCount = (rounds || []).length;
	const baseMin = Math.min(4, Math.max(2, Number(maxSources) || 8));
	const minFetched = roundCount <= 1 ? Math.min(2, baseMin) : baseMin;
	const checks = {
		roundsRun: rounds.length >= 1,
		fetchedSources: fetchedOk.length >= minFetched,
		primarySources: primarySources.length >= 1,
		qualityScore:
			qualityScore >= Math.min(qualityThreshold, 8) ||
			(requireCitations && claims.length > 0 && citedCount > 0),
		claimsExtracted: !requireCitations || claims.length > 0,
		citationsPresent: !requireCitations || citedCount > 0,
		citationsValid: !requireCitations || citationAudit?.ok === true,
		unfetchedCitations:
			!requireCitations || (citationAudit?.unfetched || []).length === 0,
		requiredQuestionsClosed:
			!requireQuestions || requiredQuestionStats.open === 0,
	};
	return {
		floorMet: Object.values(checks).every(Boolean),
		checks,
		metrics: {
			fetchedOk: fetchedOk.length,
			primarySources: primarySources.length,
			claims: claims.length,
			cited: citedCount,
			gaps: gaps.length,
			openQuestions: questionStats.open,
			closedQuestions: questionStats.closed,
			totalQuestions: questionStats.total,
			openRequiredQuestions: requiredQuestionStats.open,
			closedRequiredQuestions: requiredQuestionStats.closed,
			totalRequiredQuestions: requiredQuestionStats.total,
			qualityScore,
			minFetched,
		},
	};
}

export function createQuestionLedger(query) {
	return [
		{
			id: "Q1",
			question: trimText(sanitizeResearchQuery(query), 320),
			status: "open",
			reason: "Original research question",
			evidence: [],
			sourceIds: [],
		},
	];
}

function nextQuestionId(questions) {
	let max = 0;
	for (const q of questions || []) {
		const n = Number.parseInt(String(q.id || "").replace(/^Q/i, ""), 10);
		if (Number.isFinite(n)) max = Math.max(max, n);
	}
	return `Q${max + 1}`;
}

function findSimilarQuestion(questions, question) {
	const normalized = sanitizeResearchQuery(question).toLowerCase();
	return (questions || []).find(
		(q) =>
			q.question?.toLowerCase() === normalized ||
			jaccardSimilarity(q.question || "", normalized) >= 0.82,
	);
}

function addQuestion(questions, question, { reason = "", round = null } = {}) {
	const clean = trimText(sanitizeResearchQuery(question), 320);
	if (!clean) return null;
	const existing = findSimilarQuestion(questions, clean);
	if (existing) return existing;
	const item = {
		id: nextQuestionId(questions),
		question: clean,
		status: "open",
		reason: trimText(reason, 240),
		createdRound: round,
		evidence: [],
		sourceIds: [],
	};
	questions.push(item);
	return item;
}

function closeQuestion(
	questions,
	idOrQuestion,
	{ evidence = "", sourceIds = [], round = null } = {},
) {
	const target =
		questions.find((q) => q.id === idOrQuestion) ||
		findSimilarQuestion(questions, idOrQuestion);
	if (!target) return null;
	target.status = "closed";
	target.closedRound = target.closedRound || round;
	if (evidence)
		target.evidence = uniqueStrings([...(target.evidence || []), evidence], 4);
	if (Array.isArray(sourceIds)) {
		target.sourceIds = uniqueStrings(
			[...(target.sourceIds || []), ...sourceIds],
			8,
		);
	}
	return target;
}

export function questionProgress(questions) {
	const total = questions.length;
	const closed = questions.filter((q) => q.status === "closed").length;
	return { total, closed, open: Math.max(0, total - closed) };
}

export function updateQuestionLedger(
	questions,
	{ roundNumber, actions = [], learningPayload = {} } = {},
) {
	for (const run of actions) {
		const action = run?.action || run;
		const goal =
			action?.researchGoal && action.researchGoal !== "Original user query"
				? action.researchGoal
				: action?.query || action?.url || "";
		if (goal) {
			addQuestion(questions, goal, {
				reason: "Planned research action",
				round: roundNumber,
			});
		}
	}

	// Cap the open-question ledger growth. Discovered gap/follow-up questions
	// are useful handoffs but Gemini tends to emit one per evidence slot, which
	// blows up the ledger and inflates the `requiredQuestionsClosed` floor
	// check. Keep at most MAX_OPEN_FOLLOWUPS of them across the whole run;
	// older ones are auto-resolved as "covered by later evidence" so they
	// don't block the floor forever.
	const MAX_OPEN_FOLLOWUPS = 5;
	const followupOpen = questions.filter(
		(q) => q.status === "open" && q.reason === "Discovered gap/follow-up",
	);
	if (followupOpen.length > MAX_OPEN_FOLLOWUPS) {
		const overflow = followupOpen
			.sort((a, b) => (a.createdRound || 0) - (b.createdRound || 0))
			.slice(0, followupOpen.length - MAX_OPEN_FOLLOWUPS);
		for (const q of overflow) {
			q.status = "resolved";
			q.closedRound = roundNumber;
			q.evidence = uniqueStrings(
				[...(q.evidence || []), "Auto-resolved to cap open-question ledger"],
				4,
			);
		}
	}

	const answered = Array.isArray(learningPayload.answeredQuestions)
		? learningPayload.answeredQuestions
		: [];
	for (const item of answered) {
		if (typeof item === "string") {
			closeQuestion(questions, item, { round: roundNumber });
			continue;
		}
		const id = item?.id || item?.question;
		if (!id && item?.question) {
			const added = addQuestion(questions, item.question, {
				reason: "Answered during learning extraction",
				round: roundNumber,
			});
			if (added) closeQuestion(questions, added.id, { round: roundNumber });
			continue;
		}
		closeQuestion(questions, id, {
			evidence: item?.evidence || item?.answer || "",
			sourceIds: Array.isArray(item?.sourceIds) ? item.sourceIds : [],
			round: roundNumber,
		});
	}

	// Keep STATUS.md as a true question ledger, not a dump of every search query
	// or caveat. Follow-up queries and raw gaps stay in their own fields; only
	// explicit newQuestions become open ledger items.
	const newQuestions = Array.isArray(learningPayload.newQuestions)
		? learningPayload.newQuestions
		: [];
	for (const question of newQuestions) {
		addQuestion(questions, question, {
			reason: "Discovered gap/follow-up",
			round: roundNumber,
		});
	}

	return questions;
}

export function reconcileQuestionsFromSynthesis(
	questions,
	synthesis,
	citationAudit,
) {
	if (!synthesis?.answer || citationAudit?.ok !== true) return questions;
	const claims = Array.isArray(synthesis.claims) ? synthesis.claims : [];
	const citedIds = Array.isArray(citationAudit.cited) ? citationAudit.cited : [];
	if (claims.length === 0 || citedIds.length === 0) return questions;

	for (const question of questions) {
		if (question.status === "closed") continue;
		let bestClaim = null;
		let bestScore = 0;
		for (const claim of claims) {
			const score = jaccardSimilarity(question.question || "", claim.claim || "");
			if (score > bestScore) {
				bestScore = score;
				bestClaim = claim;
			}
		}
		if (question.id === "Q1" || bestScore >= 0.18) {
			closeQuestion(questions, question.id, {
				evidence: bestClaim?.claim || "Answered in final cited synthesis",
				sourceIds: Array.isArray(bestClaim?.sourceIds)
					? bestClaim.sourceIds
					: citedIds.slice(0, 4),
			});
		}
	}
	return questions;
}
