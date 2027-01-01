// src/search/research/rounds.mjs — The steps of one research round, in order.
//
// Every step takes the run's `state` (see createState in ../research.mjs) and
// adds what it found to it. `round` is { number, index, breadth }.

import { mergeFetchDataIntoSources, normalizeUrl } from "../sources.mjs";
import { runGeminiPrompt } from "../synthesis-runner.mjs";
import {
	buildResearchActionPrompt,
	executeResearchAction,
	normalizeGitHubFetchActions,
	parseActionPlan,
	pickAcademicFetchTargets,
	queriesToActions,
	summarizeEngineAnswers,
	validateAction,
} from "./actions.mjs";
import {
	annotateFetchedSourcesWithIds,
	dedupeFetchedSources,
	dedupeSources,
	extractEvidenceAndLearnings,
} from "./evidence.mjs";
import {
	buildFallbackQueriesFromGaps,
	evaluateResearchQuality,
	isDuplicateQuery,
	normalizeResearchQueries,
} from "./queries.mjs";
import { computeResearchFloor, updateQuestionLedger } from "./questions.mjs";
import { log, progress, sanitizeResearchQuery, uniqueStrings } from "./text.mjs";

/** Ask Gemini what to search and fetch this round. */
export async function planActions(state, round) {
	const { query, usedQueries, usedUrls } = state;
	const isFirst = round.index === 0;
	try {
		const rawPlan = await runGeminiPrompt(
			buildResearchActionPrompt(
				query,
				round.breadth,
				state.learnings,
				state.gaps,
				[...usedUrls],
			),
			{ timeoutMs: 120000 },
		);
		const actions = parseActionPlan(rawPlan, round.breadth);
		if (isFirst) {
			actions.unshift({
				type: "search",
				query,
				researchGoal: "Original user query",
			});
		}
		// Normalize GitHub root URLs into specific fetch targets
		return await normalizeGitHubFetchActions(actions, usedUrls);
	} catch (error) {
		log(`Action planning failed, using fallback queries: ${error.message}`);
		return queriesToActions(
			normalizeResearchQueries(null, query, round.breadth, {
				includeOriginal: isFirst,
				exclude: usedQueries,
			}),
		);
	}
}

/** Drop actions that repeat earlier ones, and keep the round to its size. */
export function pickActions(state, round, planned) {
	const { query, usedQueries, usedUrls } = state;
	const isNew = (action) => {
		if (action.type === "search") {
			const pass = !isDuplicateQuery(action.query, usedQueries, {
				roundIndex: round.index,
				originalQuery: query,
			});
			if (!pass) log(`Novelty gate rejected search: ${action.query}`);
			return pass;
		}
		if (action.type === "fetchUrl") {
			const pass = !usedUrls.has(action.url);
			if (!pass) log(`Novelty gate rejected fetch: ${action.url}`);
			return pass;
		}
		return false;
	};
	const actions = planned.filter(isNew).slice(0, round.breadth);

	// Force at least one fetchUrl per round when a known academic source
	// (arXiv, semantic-scholar, DOI) is present in the sources. The
	// Gemini planner occasionally emits all-search actions even when the
	// answer is in a single arXiv PDF; direct fetching gives the synthesizer
	// real PDF text and reliably passes citation audits.
	const [academic] = pickAcademicFetchTargets(state.sources, usedUrls);
	if (academic && !actions.some((action) => action.type === "fetchUrl")) {
		actions.push({
			type: "fetchUrl",
			url: academic.url,
			researchGoal: `Direct fetch of known academic source: ${academic.label || academic.url}`,
		});
		log(`Forced fetchUrl for academic source: ${academic.url}`);
	}
	return actions;
}

/** Run the round's actions, three at a time; results keep the actions' order. */
export async function runActions(state, round, actions) {
	const { counts, tracker } = state;
	const runs = new Array(actions.length);
	let next = 0;

	async function worker() {
		while (next < actions.length) {
			const i = next++;
			const action = actions[i];
			const target = action.query || action.url;
			const position = `${i + 1}/${actions.length}`;
			progress(`round-${round.number}:action-${position}`);
			log(`Action ${position} [${action.type}]: ${target.slice(0, 80)}`);
			tracker.startAction(action.type, target.slice(0, 60));
			runs[i] = await executeResearchAction(action, {
				locale: state.locale,
				short: state.short,
				usedQueries: state.usedQueries,
				usedUrls: state.usedUrls,
				maxChars: 8000,
			});
			tracker.endAction();
		}
	}
	await Promise.all(
		Array.from({ length: Math.min(3, actions.length) }, () => worker()),
	);

	for (const [i, action] of actions.entries()) {
		const run = runs[i];
		counts.actions++;
		if (action.type === "search") counts.searches++;
		if (action.type === "fetchUrl") {
			counts.fetches++;
			tracker.endFetch(run.ok);
		}
		if (!run.ok) {
			state.engineFailures.push({
				round: round.number,
				type: action.type,
				target: action.query || action.url,
				error: run.error,
			});
			log(`Action failed: ${run.error}`);
		}
	}
	return runs;
}

const ofType = (runs, type) => runs.filter((run) => run.action.type === type);

/** Keep the sources the actions found, and fetch the best of them to read. */
export async function collectSources(state, round, runs) {
	const searches = ofType(runs, "search");
	const fetches = ofType(runs, "fetchUrl");
	updateQuestionLedger(state.questions, {
		roundNumber: round.number,
		actions: runs,
	});
	state.sources = dedupeSources([
		state.sources,
		searches.flatMap((run) => run.sources || []),
		fetches.flatMap((run) => run.sources || []),
	]);
	state.fetched = dedupeFetchedSources([
		...state.fetched,
		...fetches.map((run) => run.fetchResult).filter(Boolean),
	]);

	const budget =
		state.options.maxSources -
		state.fetched.filter(
			(source) => source?.content || source?.contentChars > 100,
		).length;
	if (budget > 0 && state.sources.length > 0) {
		progress(`round-${round.number}:fetching`);
		const candidates = notYetFetched(state.sources, state.fetched);
		// Loaded on first use: it pulls in the page and PDF readers.
		const { fetchMultipleSources } = await import("../fetch-source.mjs");
		const fetched = await fetchMultipleSources(
			candidates,
			Math.min(budget, candidates.length),
			8000,
			Math.min(3, budget),
		);
		state.fetched = dedupeFetchedSources([...state.fetched, ...fetched]);
		state.sources = mergeFetchDataIntoSources(state.sources, state.fetched);
	}
	state.fetched = annotateFetchedSourcesWithIds(state.fetched, state.sources);
}

function notYetFetched(sources, fetched) {
	const keysOf = (source) =>
		[source?.canonicalUrl, source?.finalUrl, source?.url]
			.map((url) => {
				try {
					return normalizeUrl(url || "");
				} catch {
					return "";
				}
			})
			.filter(Boolean);
	const seen = new Set(fetched.flatMap(keysOf));
	return sources.filter((source) => {
		const keys = keysOf(source);
		return keys.length > 0 && keys.every((key) => !seen.has(key));
	});
}

/** Read the fetched sources, and record the round with what it learned. */
export async function learnFromSources(state, round, runs) {
	const roundNumber = round.number;
	progress(`round-${roundNumber}:evidence`);
	progress(`round-${roundNumber}:learning`);
	// One Gemini prompt for both: evidence and learnings are drawn from largely
	// the same input.
	const { evidence, evidenceError, learningPayload, learningError } =
		await extractEvidenceAndLearnings({
			query: state.query,
			questions: state.questions,
			fetchedSources: state.fetched,
			extractedSourceKeys: state.extractedSourceKeys,
			roundQueries: runs.map(({ action }) => ({
				query: action.query || action.url || "",
				researchGoal: action.researchGoal || "",
			})),
			searchSummaries: ofType(runs, "search").map((run) => ({
				query: run.action.query,
				researchGoal: run.action.researchGoal,
				error: run.error || "",
				engines: summarizeEngineAnswers(run.result),
			})),
			evidenceItems: state.evidence,
		});
	if (evidenceError) log(`Evidence extraction failed: ${evidenceError}`);
	state.evidence = [...state.evidence, ...evidence];
	for (const item of evidence) {
		updateQuestionLedger(state.questions, {
			roundNumber,
			learningPayload: {
				answeredQuestions: item.answers || [],
				newQuestions: item.newQuestions || [],
			},
		});
	}

	if (learningError) log(`Learning extraction failed: ${learningError}`);
	const learnings = strings(learningPayload.learnings, 8);
	const gaps = strings(learningPayload.gaps, 6);
	state.learnings = uniqueStrings([...state.learnings, ...learnings]);
	state.gaps = uniqueStrings([...state.gaps, ...gaps]);
	updateQuestionLedger(state.questions, {
		roundNumber,
		actions: [],
		learningPayload,
		gaps,
	});
	state.rounds.push({
		round: roundNumber,
		actions: runs.map(({ action, error, sources }) => ({
			type: action.type,
			query: action.query || "",
			url: action.url || "",
			researchGoal: action.researchGoal || "",
			error: error || "",
			sourceCount: sources?.length || 0,
		})),
		learnings,
		gaps,
		evidence,
		evidenceError,
		learningError,
	});
	return learningPayload.followUpQueries || [];
}

const strings = (items, limit) =>
	Array.isArray(items) ? items.map(String).filter(Boolean).slice(0, limit) : [];

/**
 * Score the research so far. `stopReason` is set when it is good enough to stop:
 * Gemini's score alone is not, the sources must also pass the fixed checks.
 */
export async function evaluateRound(state, round) {
	const { options, qualityHistory, qualityThreshold, tracker } = state;
	progress(`round-${round.number}:evaluating`);
	tracker.endRound();
	const isLast = round.number === options.iterations;
	if (!isLast) tracker.startRound(round.number + 1);
	const evaluation = isLast
		? {
				score: qualityHistory.at(-1) ?? 5,
				knowledgeGaps: [],
				shouldContinue: false,
				nextActions: [],
				terminationReason: null,
			}
		: await evaluateResearchQuality(
				state.query,
				state.rounds,
				state.learnings,
				state.gaps,
				qualityHistory,
			);
	const { score, shouldContinue, nextActions, terminationReason } = evaluation;
	const knowledgeGaps = evaluation.knowledgeGaps || [];
	qualityHistory.push(score);
	state.gaps = uniqueStrings([...state.gaps, ...knowledgeGaps]);
	updateQuestionLedger(state.questions, {
		roundNumber: round.number,
		gaps: knowledgeGaps,
	});
	const { floorMet } = computeResearchFloor({
		sources: state.sources,
		fetchedSources: state.fetched,
		gaps: state.gaps,
		questions: state.questions,
		rounds: state.rounds,
		qualityScore: score,
		qualityThreshold,
		maxSources: options.maxSources,
		requireCitations: false,
		requireQuestions: false,
	});
	log(
		`Quality score round ${round.number}: ${score.toFixed(1)} (shouldContinue: ${shouldContinue}, floor: ${floorMet})`,
	);
	const goodEnough =
		score >= qualityThreshold &&
		floorMet &&
		(!shouldContinue || terminationReason === "quality_threshold");
	if (!goodEnough) return { nextActions };
	log(
		`Research floor reached (score: ${score.toFixed(1)}). Terminating early.`,
	);
	return { nextActions, stopReason: terminationReason || "quality_threshold" };
}

/**
 * The next round's actions: follow-ups first, then the evaluator's, then the
 * open gaps. Null when there are too few, so the next round plans its own.
 */
export function nextActions(state, round, followUpQueries, suggested) {
	const { query } = state;
	const breadth = Math.max(1, Math.ceil(round.breadth / 2));
	let actions = followUpQueries
		.map((followUp) => ({
			type: "search",
			query: sanitizeResearchQuery(String(followUp)),
			researchGoal: "Follow-up from learning extraction",
		}))
		.filter((a) => a.query && a.query.toLowerCase() !== query.toLowerCase())
		.slice(0, breadth);

	if (actions.length < breadth) {
		const valid = suggested.map((a) => validateAction(a)).filter(Boolean);
		actions = [...actions, ...valid].slice(0, breadth);
	}
	if (actions.length < breadth && state.gaps.length > 0) {
		const fallbacks = buildFallbackQueriesFromGaps(
			state.gaps,
			query,
			state.usedQueries,
			breadth - actions.length,
			round.index + 1,
		);
		if (fallbacks.length > 0) {
			log(`Generated ${fallbacks.length} gap-driven fallback actions.`);
		}
		actions = [...actions, ...queriesToActions(fallbacks)].slice(0, breadth);
	}
	return actions.length >= breadth ? actions : null;
}
