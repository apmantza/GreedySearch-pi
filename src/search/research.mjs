// src/search/research.mjs — Iterative deep-research orchestration
//
// Research mode borrows the small-loop architecture from open deep-research:
// plan focused queries, run broad search, extract compact learnings + follow-up
// directions, then produce a final report. It deliberately reuses GreedySearch's
// no-API browser engines and source fetchers instead of Firecrawl/OpenAI.
//
// This file is the order of things; each step lives in ./research/.

import { RESEARCH_ENGINES } from "./constants.mjs";
import { createProgressTracker } from "./progress.mjs";
import {
	writeResearchBundle,
	writeResearchSourcesToFiles,
} from "./research/bundle.mjs";
import { auditCitations, runCitationUrlCheck } from "./research/citations.mjs";
import { annotateFetchedSourcesWithIds } from "./research/evidence.mjs";
import { clampResearchOptions } from "./research/queries.mjs";
import {
	computeResearchFloor,
	createQuestionLedger,
	questionProgress,
	reconcileQuestionsFromSynthesis,
} from "./research/questions.mjs";
import { writeReport } from "./research/report.mjs";
import {
	collectSources,
	evaluateRound,
	learnFromSources,
	nextActions,
	pickActions,
	planActions,
	runActions,
} from "./research/rounds.mjs";
import { log, progress } from "./research/text.mjs";
import { classifyResearchComplexity } from "./scale-aware.mjs";
import { runSimpleResearchMode } from "./simple-research.mjs";

export async function runResearchMode({
	query,
	breadth,
	iterations,
	maxSources,
	locale = null,
	qualityThreshold = 8.5,
	writeBundle = process.env.GREEDY_RESEARCH_BUNDLE !== "0",
	researchOutDir = null,
} = {}) {
	const options = clampResearchOptions({ breadth, iterations, maxSources });

	// Unless the caller chose a size, the question decides it: a simple one skips
	// the rounds (~70% faster), any other sets how many there are.
	if (breadth == null && iterations == null) {
		const size = await classify(query);
		if (size?.complexity === "simple") {
			log("Simple query detected — using fast single-pass path");
			return runSimpleResearchMode({
				query,
				locale,
				maxSources: Math.min(maxSources ?? 5, 5),
				qualityThreshold,
				writeBundle,
				researchOutDir,
			});
		}
		if (size) {
			options.breadth = size.suggestedBreadth;
			options.iterations = size.suggestedIterations;
		}
	}

	const state = createState({
		query,
		locale,
		options,
		qualityThreshold,
	});
	log(
		`Research mode: breadth ${options.breadth}, iterations ${options.iterations}, qualityThreshold ${qualityThreshold}, engines ${RESEARCH_ENGINES.join(",")}, synthesizer gemini`,
	);
	const stopReason = await runRounds(state);

	progress("final-report");
	const synthesis = await writeReport(state);
	const checks = await checkReport(state, synthesis, stopReason);
	const { bundle, files } = await saveFiles(state, synthesis, checks, {
		writeBundle,
		researchOutDir,
	});
	progress("done");
	state.tracker.finish();
	return toResult(state, synthesis, checks, bundle, files);
}

async function classify(query) {
	try {
		const size = await classifyResearchComplexity(query);
		log(`Complexity: ${size.complexity} (${size.reasoning})`);
		return size;
	} catch (error) {
		log(`Scale classification failed, using defaults: ${error.message}`);
		return null;
	}
}

/** What a run knows so far. The steps in ./research/rounds.mjs add to it. */
function createState({ query, locale, options, qualityThreshold }) {
	const tracker = createProgressTracker({
		totalActions: options.iterations * options.breadth,
		totalRounds: options.iterations,
		totalFetches: options.iterations, // estimate: ~1 fetch per round
		silent: process.env.GREEDY_RESEARCH_QUIET === "1",
	});
	tracker.startRound(1);
	return {
		query,
		locale,
		options,
		qualityThreshold,
		tracker,
		startMs: Date.now(),
		rounds: [],
		learnings: [],
		gaps: [],
		questions: createQuestionLedger(query),
		sources: [],
		fetched: [],
		evidence: [],
		extractedSourceKeys: new Set(),
		usedQueries: new Set(),
		usedUrls: new Set(),
		qualityHistory: [],
		counts: { actions: 0, searches: 0, fetches: 0 },
		engineFailures: [],
	};
}

/** Run the rounds, each half as broad as the one before; says why they ended. */
async function runRounds(state) {
	const { breadth, iterations } = state.options;
	let planned = null;
	for (let index = 0; index < iterations; index++) {
		const round = {
			index,
			number: index + 1,
			breadth: Math.max(1, Math.ceil(breadth / 2 ** index)),
		};
		progress(`round-${round.number}:planning`);
		let actions = planned ? pickActions(state, round, planned) : [];
		if (!actions.length)
			actions = pickActions(state, round, await planActions(state, round));
		// A round without one would take its time, and count as research.
		if (!actions.length) return "no_novel_actions";
		const runs = await runActions(state, round, actions);
		await collectSources(state, round, runs);
		const followUps = await learnFromSources(state, round, runs);
		const evaluation = await evaluateRound(state, round);
		if (evaluation.stopReason) return evaluation.stopReason;
		planned = nextActions(state, round, followUps, evaluation.nextActions);
	}
	return "max_rounds";
}

/** Audit the citations, settle the questions, and decide if the run did enough. */
async function checkReport(state, synthesis, stopReason) {
	const finishedMs = Date.now();
	state.fetched = annotateFetchedSourcesWithIds(state.fetched, state.sources);
	progress("audit-citations");
	const citationAudit = auditCitations(synthesis.answer || "", state.sources);
	const citationUrls = await runCitationUrlCheck(state.sources, citationAudit);
	reconcileQuestionsFromSynthesis(state.questions, synthesis, citationAudit);
	const floor = computeResearchFloor({
		sources: state.sources,
		fetchedSources: state.fetched,
		synthesis,
		citationAudit,
		gaps: state.gaps,
		questions: state.questions,
		rounds: state.rounds,
		qualityScore: state.qualityHistory.at(-1) || 0,
		qualityThreshold: state.qualityThreshold,
		maxSources: state.options.maxSources,
	});
	let terminationReason = stopReason;
	if (floor.floorMet && stopReason === "max_rounds") {
		terminationReason = "done_floor_met";
	} else if (!floor.floorMet && stopReason === "quality_threshold") {
		terminationReason = "max_rounds_floor_unmet";
	}
	const manifest = {
		startedAt: new Date(state.startMs).toISOString(),
		finishedAt: new Date(finishedMs).toISOString(),
		durationMs: finishedMs - state.startMs,
		engines: RESEARCH_ENGINES,
		synthesizer: "gemini",
		rounds: state.rounds.length,
		actionsRun: state.counts.actions,
		searches: state.counts.searches,
		fetches: state.counts.fetches,
		sourcesFetched: readable(state.fetched).length,
		engineFailures: state.engineFailures,
		terminationReason,
		floorMet: floor.floorMet,
	};
	return { citationAudit, citationUrls, floor, manifest };
}

const readable = (fetched) => fetched.filter((s) => s?.contentChars > 100);

/** Save the report's folder or, without one, just the sources. */
async function saveFiles(
	state,
	synthesis,
	checks,
	{ writeBundle, researchOutDir },
) {
	let bundle = null;
	if (writeBundle) {
		progress("bundle");
		try {
			const { sourceFiles, ...written } = await writeResearchBundle({
				query: state.query,
				rounds: state.rounds,
				sources: state.sources,
				fetchedSources: state.fetched,
				evidenceItems: state.evidence,
				synthesis,
				...checks,
				allGaps: state.gaps,
				questions: state.questions,
				outDir: researchOutDir,
			});
			return { bundle: written, files: sourceFiles };
		} catch (error) {
			bundle = { error: error.message || String(error) };
		}
	}
	return { bundle, files: await writeResearchSourcesToFiles(state.fetched) };
}

function toResult(state, synthesis, checks, bundle, files) {
	const { options, sources, fetched, questions } = state;
	const { citationAudit, citationUrls, floor, manifest } = checks;
	return {
		query: state.query,
		_research: {
			mode: "iterative",
			breadth: options.breadth,
			iterations: options.iterations,
			maxSources: options.maxSources,
			rounds: state.rounds,
			learnings: state.learnings,
			gaps: state.gaps,
			evidence: state.evidence,
			questions,
			questionProgress: questionProgress(questions),
			qualityHistory: state.qualityHistory,
			terminationReason: manifest.terminationReason,
			qualityThreshold: state.qualityThreshold,
			floor,
			bundle,
			manifest,
		},
		_citationAudit: citationAudit,
		_citationUrls: citationUrls,
		_sources: sources,
		_fetchedSources: files,
		_synthesis: synthesis,
		_confidence: {
			sourcesCount: sources.length,
			fetchedSourceSuccessRate:
				fetched.length > 0
					? Number((readable(fetched).length / fetched.length).toFixed(2))
					: 0,
			agreementLevel: synthesis.agreement?.level || "mixed",
			floorMet: floor.floorMet,
		},
	};
}
