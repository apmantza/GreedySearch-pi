// src/search/research.mjs — Iterative deep-research orchestration
//
// Research mode borrows the small-loop architecture from open deep-research:
// plan focused queries, run broad search, extract compact learnings + follow-up
// directions, then produce a final report. It deliberately reuses GreedySearch's
// no-API browser engines and source fetchers instead of Firecrawl/OpenAI.

import { RESEARCH_ENGINES } from "./constants.mjs";
import { createProgressTracker } from "./progress.mjs";
import {
	buildResearchActionPrompt,
	executeResearchAction,
	normalizeGitHubFetchActions,
	parseActionPlan,
	pickAcademicFetchTargets,
	queriesToActions,
	summarizeEngineAnswers,
	validateAction,
} from "./research/actions.mjs";
import {
	writeResearchBundle,
	writeResearchSourcesToFiles,
} from "./research/bundle.mjs";
import { auditCitations, runCitationUrlCheck } from "./research/citations.mjs";
import {
	annotateFetchedSourcesWithIds,
	dedupeFetchedSources,
	dedupeSources,
	extractEvidenceAndLearnings,
} from "./research/evidence.mjs";
import {
	buildFallbackQueriesFromGaps,
	clampResearchOptions,
	evaluateResearchQuality,
	isDuplicateQuery,
	normalizeResearchQueries,
} from "./research/queries.mjs";
import {
	computeResearchFloor,
	createQuestionLedger,
	questionProgress,
	reconcileQuestionsFromSynthesis,
	updateQuestionLedger,
} from "./research/questions.mjs";
import {
	buildFinalReportPrompt,
	buildSynthesisFromEvidencePrompt,
} from "./research/report.mjs";
import {
	parseGeminiJson,
	sanitizeResearchQuery,
	uniqueStrings,
} from "./research/text.mjs";
import { classifyResearchComplexity } from "./scale-aware.mjs";
import { runSimpleResearchMode } from "./simple-research.mjs";
import { mergeFetchDataIntoSources, normalizeUrl } from "./sources.mjs";
import { runGeminiPrompt } from "./synthesis-runner.mjs";
import { reportFields } from "./synthesis.mjs";

async function fetchMultipleResearchSources(...args) {
	const { fetchMultipleSources } = await import("./fetch-source.mjs");
	return fetchMultipleSources(...args);
}

export async function runResearchMode({
	query,
	breadth,
	iterations,
	maxSources,
	locale = null,
	short = false,
	qualityThreshold = 8.5,
	writeBundle = process.env.GREEDY_RESEARCH_BUNDLE !== "0",
	researchOutDir = null,
} = {}) {
	const options = clampResearchOptions({ breadth, iterations, maxSources });

	// ── Scale-aware fast path ────────────────────────────────────────────────
	// When breadth and iterations are at defaults (not user-specified), classify
	// the query complexity. Simple queries bypass the iterative loop entirely
	// for ~70% faster results and lower API cost.
	const userSpecifiedBreadth = breadth !== undefined && breadth !== null;
	const userSpecifiedIterations =
		iterations !== undefined && iterations !== null;
	const atDefaults = !userSpecifiedBreadth && !userSpecifiedIterations;

	if (atDefaults) {
		try {
			const classification = await classifyResearchComplexity(query);
			process.stderr.write(
				`[greedysearch] Complexity: ${classification.complexity} (${classification.reasoning})\n`,
			);
			if (classification.complexity === "simple") {
				process.stderr.write(
					`[greedysearch] Simple query detected — using fast single-pass path\n`,
				);
				return runSimpleResearchMode({
					query,
					locale,
					maxSources: Math.min(maxSources ?? 5, 5),
					qualityThreshold,
					writeBundle,
					researchOutDir,
				});
			}
			// For moderate/complex: use classifier suggestions as hints if user
			// didn't specify values. This tightens the loop for moderate queries
			// without changing the user-explicit path.
			if (!userSpecifiedBreadth) {
				options.breadth = classification.suggestedBreadth;
			}
			if (!userSpecifiedIterations) {
				options.iterations = classification.suggestedIterations;
			}
		} catch (error) {
			process.stderr.write(
				`[greedysearch] Scale classification failed, using defaults: ${error.message}\n`,
			);
		}
	}

	const rounds = [];
	let allLearnings = [];
	let allGaps = [];
	const questions = createQuestionLedger(query);
	let activeActions = null;
	let combinedSources = [];
	let fetchedSources = [];
	let evidenceItems = [];
	const extractedSourceKeys = new Set();
	const usedQueries = new Set();
	const usedUrls = new Set();
	const qualityHistory = [];
	let terminationReason = "max_rounds";

	// Manifest tracking
	const startedAt = new Date().toISOString();
	const startMs = Date.now();
	let totalActionsRun = 0;
	let totalSearches = 0;
	let totalFetches = 0;
	const engineFailures = [];

	// Progress bar with ETA — pre-compute totals from plan so the bar
	// reflects the full run, not just the current round. The actual
	// actions per round come from Gemini's plan; we estimate 1 fetch
	// per academic source found.
	const progressTracker = createProgressTracker({
		totalActions: options.iterations * options.breadth,
		totalRounds: options.iterations,
		totalFetches: options.iterations, // estimate: ~1 fetch per round
		silent: process.env.GREEDY_RESEARCH_QUIET === "1",
	});
	progressTracker.startRound(1);

	process.stderr.write(
		`[greedysearch] Research mode: breadth ${options.breadth}, iterations ${options.iterations}, qualityThreshold ${qualityThreshold}, engines ${RESEARCH_ENGINES.join(",")}, synthesizer gemini\n`,
	);

	for (let roundIndex = 0; roundIndex < options.iterations; roundIndex++) {
		const roundNumber = roundIndex + 1;
		const roundBreadth = Math.max(
			1,
			Math.ceil(options.breadth / 2 ** roundIndex),
		);
		process.stderr.write(`PROGRESS:research:round-${roundNumber}:planning\n`);

		if (!activeActions) {
			try {
				// Action-based planning: produces search + fetchUrl actions
				const rawPlan = await runGeminiPrompt(
					buildResearchActionPrompt(query, roundBreadth, allLearnings, allGaps, [
						...usedUrls,
					]),
					{ timeoutMs: 120000 },
				);
				let planActions = parseActionPlan(rawPlan, roundBreadth);

				// On first round, ensure the original query is included
				if (roundIndex === 0) {
					planActions.unshift({
						type: "search",
						query,
						researchGoal: "Original user query",
					});
				}

				// Normalize GitHub root URLs into specific fetch targets
				planActions = await normalizeGitHubFetchActions(planActions, usedUrls);
				activeActions = planActions;
			} catch (error) {
				process.stderr.write(
					`[greedysearch] Action planning failed, using fallback queries: ${error.message}\n`,
				);
				// Fallback: use query-only planning
				const fallbackQueries = normalizeResearchQueries(
					null,
					query,
					roundBreadth,
					{
						includeOriginal: roundIndex === 0,
						exclude: usedQueries,
					},
				);
				activeActions = queriesToActions(fallbackQueries);
			}
		}

		// Novelty gate: reject exact and near-duplicate search actions
		const noveltyFiltered = (activeActions || []).filter((action) => {
			if (action.type === "search") {
				const pass = !isDuplicateQuery(action.query, usedQueries, {
					roundIndex,
					originalQuery: query,
				});
				if (!pass) {
					process.stderr.write(
						`[greedysearch] Novelty gate rejected search: ${action.query}\n`,
					);
				}
				return pass;
			}
			if (action.type === "fetchUrl") {
				const pass = !usedUrls.has(action.url);
				if (!pass) {
					process.stderr.write(
						`[greedysearch] Novelty gate rejected fetch: ${action.url}\n`,
					);
				}
				return pass;
			}
			return false;
		});

		const roundActions = noveltyFiltered.slice(0, roundBreadth);

		// Force at least one fetchUrl per round when a known academic source
		// (arXiv, semantic-scholar, DOI) is present in combinedSources. The
		// Gemini planner occasionally emits all-search actions even when the
		// answer is in a single arXiv PDF; direct fetching gives the synthesizer
		// real PDF text and reliably passes citation audits.
		const academicTargets = pickAcademicFetchTargets(combinedSources, usedUrls);
		const hasFetch = roundActions.some((a) => a.type === "fetchUrl");
		if (!hasFetch && academicTargets.length > 0) {
			const injectTarget = academicTargets[0];
			roundActions.push({
				type: "fetchUrl",
				url: injectTarget.url,
				researchGoal: `Direct fetch of known academic source: ${injectTarget.label || injectTarget.url}`,
			});
			process.stderr.write(
				`[greedysearch] Forced fetchUrl for academic source: ${injectTarget.url}\n`,
			);
		}

		const actionResults = new Array(roundActions.length);
		const actionWorkerCount = Math.min(3, roundActions.length);
		let nextActionIndex = 0;

		async function actionWorker() {
			while (true) {
				const i = nextActionIndex++;
				if (i >= roundActions.length) return;

				const action = roundActions[i];
				process.stderr.write(
					`PROGRESS:research:round-${roundNumber}:action-${i + 1}/${roundActions.length}\n`,
				);
				process.stderr.write(
					`[greedysearch] Action ${i + 1}/${roundActions.length} [${action.type}]: ${(action.query || action.url).slice(0, 80)}\n`,
				);
				progressTracker.startAction(
					action.type,
					(action.query || action.url || "").slice(0, 60),
				);
				const run = await executeResearchAction(action, {
					locale,
					short,
					usedQueries,
					usedUrls,
					maxChars: 8000,
				});
				progressTracker.endAction();
				actionResults[i] = run;
			}
		}

		await Promise.all(
			Array.from({ length: actionWorkerCount }, () => actionWorker()),
		);

		const actionRuns = [];
		for (let i = 0; i < roundActions.length; i++) {
			const action = roundActions[i];
			const run = actionResults[i];
			actionRuns.push(run);
			totalActionsRun++;
			if (action.type === "search") totalSearches++;
			if (action.type === "fetchUrl") {
				totalFetches++;
				progressTracker.endFetch(run.ok);
			}
			if (!run.ok) {
				engineFailures.push({
					round: roundNumber,
					type: action.type,
					target: action.query || action.url,
					error: run.error,
				});
				process.stderr.write(`[greedysearch] Action failed: ${run.error}\n`);
			}
		}

		// Collect sources from search actions
		const searchActionRuns = actionRuns.filter((r) => r.action.type === "search");
		const fetchActionRuns = actionRuns.filter(
			(r) => r.action.type === "fetchUrl",
		);
		updateQuestionLedger(questions, { roundNumber, actions: actionRuns });

		combinedSources = dedupeSources([
			combinedSources,
			searchActionRuns.flatMap((run) => run.sources || []),
			fetchActionRuns.flatMap((run) => run.sources || []),
		]);

		// Merge direct fetch results into fetchedSources
		for (const fetchRun of fetchActionRuns) {
			if (fetchRun.fetchResult) {
				fetchedSources.push(fetchRun.fetchResult);
			}
		}
		fetchedSources = dedupeFetchedSources(fetchedSources);

		// Fetch additional top-ranked sources from search results
		const remainingFetchBudget = Math.max(
			0,
			options.maxSources -
				fetchedSources.filter(
					(source) => source?.content || source?.contentChars > 100,
				).length,
		);
		if (remainingFetchBudget > 0 && combinedSources.length > 0) {
			process.stderr.write(`PROGRESS:research:round-${roundNumber}:fetching\n`);
			const fetchedUrlKeys = new Set();
			const safeNormalizeFetchUrl = (value) => {
				try {
					return normalizeUrl(value || "");
				} catch {
					return "";
				}
			};
			for (const source of fetchedSources) {
				for (const value of [source?.url, source?.finalUrl, source?.canonicalUrl]) {
					const key = safeNormalizeFetchUrl(value);
					if (key) fetchedUrlKeys.add(key);
				}
			}
			const fetchCandidates = combinedSources.filter((source) => {
				const keys = [source?.canonicalUrl, source?.finalUrl, source?.url]
					.map((value) => safeNormalizeFetchUrl(value))
					.filter(Boolean);
				return keys.length > 0 && keys.every((key) => !fetchedUrlKeys.has(key));
			});
			const fetched = await fetchMultipleResearchSources(
				fetchCandidates,
				Math.min(remainingFetchBudget, fetchCandidates.length),
				8000,
				Math.min(3, remainingFetchBudget || 1),
			);
			fetchedSources = dedupeFetchedSources([...fetchedSources, ...fetched]);
			combinedSources = mergeFetchDataIntoSources(combinedSources, fetchedSources);
		}
		fetchedSources = annotateFetchedSourcesWithIds(
			fetchedSources,
			combinedSources,
		);

		// Build round query summary for the merged evidence + learning prompt.
		const roundQueries = actionRuns.map((run) => ({
			query: run.action.query || run.action.url || "",
			researchGoal: run.action.researchGoal || "",
		}));

		// Evidence extraction and learning extraction are merged into a single
		// Gemini prompt/response (one browser round-trip instead of two) since
		// they consume largely overlapping inputs (fetched sources + question
		// ledger). See buildEvidenceAndLearningPrompt / extractEvidenceAndLearnings.
		process.stderr.write(`PROGRESS:research:round-${roundNumber}:evidence\n`);
		process.stderr.write(`PROGRESS:research:round-${roundNumber}:learning\n`);
		const combinedExtraction = await extractEvidenceAndLearnings({
			query,
			questions,
			fetchedSources,
			extractedSourceKeys,
			roundQueries,
			searchSummaries: searchActionRuns.map((run) => ({
				query: run.action.query,
				researchGoal: run.action.researchGoal,
				error: run.error || "",
				engines: summarizeEngineAnswers(run.result),
			})),
			evidenceItems,
		});
		const evidenceRun = {
			evidence: combinedExtraction.evidence,
			error: combinedExtraction.evidenceError,
		};
		if (evidenceRun.error) {
			process.stderr.write(
				`[greedysearch] Evidence extraction failed: ${evidenceRun.error}\n`,
			);
		}
		evidenceItems = [...evidenceItems, ...evidenceRun.evidence];
		for (const evidence of evidenceRun.evidence) {
			updateQuestionLedger(questions, {
				roundNumber,
				learningPayload: {
					answeredQuestions: evidence.answers || [],
					newQuestions: evidence.newQuestions || [],
				},
			});
		}

		const learningPayload = combinedExtraction.learningPayload;
		const learningError = combinedExtraction.learningError;
		if (learningError) {
			process.stderr.write(
				`[greedysearch] Learning extraction failed: ${learningError}\n`,
			);
		}

		const learnings = Array.isArray(learningPayload.learnings)
			? learningPayload.learnings
					.map((l) => String(l))
					.filter(Boolean)
					.slice(0, 8)
			: [];
		const gaps = Array.isArray(learningPayload.gaps)
			? learningPayload.gaps
					.map((g) => String(g))
					.filter(Boolean)
					.slice(0, 6)
			: [];
		allLearnings = uniqueStrings([...allLearnings, ...learnings]);
		allGaps = uniqueStrings([...allGaps, ...gaps]);
		updateQuestionLedger(questions, {
			roundNumber,
			actions: [],
			learningPayload,
			gaps,
		});
		rounds.push({
			round: roundNumber,
			actions: actionRuns.map((run) => ({
				type: run.action.type,
				query: run.action.query || "",
				url: run.action.url || "",
				researchGoal: run.action.researchGoal || "",
				error: run.error || "",
				sourceCount: run.sources?.length || 0,
			})),
			learnings,
			gaps,
			evidence: evidenceRun.evidence,
			evidenceError: evidenceRun.error,
			learningError,
		});

		// Quality evaluation
		process.stderr.write(`PROGRESS:research:round-${roundNumber}:evaluating\n`);
		progressTracker.endRound();
		if (roundNumber < options.iterations) {
			progressTracker.startRound(roundNumber + 1);
		}
		const isFinalRound = roundNumber === options.iterations;
		const evaluation = isFinalRound
			? {
					score:
						qualityHistory.length > 0 ? qualityHistory[qualityHistory.length - 1] : 5,
					coverage: {},
					knowledgeGaps: [],
					shouldContinue: false,
					nextActions: [],
					terminationReason: null,
					evaluationError: "",
				}
			: await evaluateResearchQuality(
					query,
					rounds,
					allLearnings,
					allGaps,
					qualityHistory,
				);
		qualityHistory.push(evaluation.score);
		allGaps = uniqueStrings([...allGaps, ...(evaluation.knowledgeGaps || [])]);
		updateQuestionLedger(questions, {
			roundNumber,
			gaps: evaluation.knowledgeGaps || [],
		});
		const preliminaryFloor = computeResearchFloor({
			sources: combinedSources,
			fetchedSources,
			gaps: allGaps,
			questions,
			rounds,
			qualityScore: evaluation.score,
			qualityThreshold,
			maxSources: options.maxSources,
			requireCitations: false,
			requireQuestions: false,
		});
		process.stderr.write(
			`[greedysearch] Quality score round ${roundNumber}: ${evaluation.score.toFixed(1)} (shouldContinue: ${evaluation.shouldContinue}, floor: ${preliminaryFloor.floorMet})\n`,
		);

		// Early termination is outcome-first: Gemini quality alone is not enough.
		// Stop early only when the score is high AND deterministic source/floor checks pass.
		if (
			evaluation.score >= qualityThreshold &&
			preliminaryFloor.floorMet &&
			(!evaluation.shouldContinue ||
				evaluation.terminationReason === "quality_threshold")
		) {
			terminationReason = evaluation.terminationReason || "quality_threshold";
			process.stderr.write(
				`[greedysearch] Research floor reached (score: ${evaluation.score.toFixed(1)}). Terminating early.\n`,
			);
			break;
		}

		const nextBreadth = Math.max(1, Math.ceil(roundBreadth / 2));

		// Convert learning follow-ups to search actions
		const followUpActions = (learningPayload.followUpQueries || [])
			.map((q) => ({
				type: "search",
				query: sanitizeResearchQuery(String(q)),
				researchGoal: "Follow-up from learning extraction",
			}))
			.filter((a) => a.query && a.query.toLowerCase() !== query.toLowerCase())
			.slice(0, nextBreadth);

		// Augment with evaluator's nextActions if follow-ups are insufficient
		let nextActiveActions = followUpActions;
		if (
			nextActiveActions.length < nextBreadth &&
			evaluation.nextActions.length > 0
		) {
			const evaluatorActions = evaluation.nextActions
				.map((a) => validateAction(a))
				.filter(Boolean);
			const merged = [...nextActiveActions, ...evaluatorActions];
			nextActiveActions = merged.slice(0, nextBreadth);
		}

		// Gap-driven fallback actions (search type)
		if (nextActiveActions.length < nextBreadth && allGaps.length > 0) {
			const fallbacks = buildFallbackQueriesFromGaps(
				allGaps,
				query,
				usedQueries,
				nextBreadth - nextActiveActions.length,
				roundIndex + 1,
			);
			const fallbackActions = fallbacks.map((f) => ({
				type: "search",
				query: f.query,
				researchGoal: f.researchGoal,
			}));
			nextActiveActions = [...nextActiveActions, ...fallbackActions].slice(
				0,
				nextBreadth,
			);
			if (fallbacks.length > 0) {
				process.stderr.write(
					`[greedysearch] Generated ${fallbacks.length} gap-driven fallback actions.\n`,
				);
			}
		}

		// If still insufficient, re-plan from accumulated learnings
		activeActions =
			nextActiveActions.length >= nextBreadth ? nextActiveActions : null;
	}

	process.stderr.write("PROGRESS:research:final-report\n");
	let synthesis = {
		answer: allLearnings.length
			? allLearnings.map((learning) => `- ${learning}`).join("\n")
			: "Research completed, but no structured learnings were extracted.",
		agreement: { level: "mixed", summary: "Research synthesis fallback." },
		differences: [],
		caveats: [],
		claims: [],
		recommendedSources: combinedSources.slice(0, 4).map((source) => source.id),
		synthesized: false,
	};
	try {
		const rawReport = await runGeminiPrompt(
			buildFinalReportPrompt(
				query,
				rounds,
				combinedSources,
				questions,
				evidenceItems,
			),
			{ timeoutMs: 180000 },
		);
		const parsed = reportFields(parseGeminiJson(rawReport, {}));
		const hasClaims = Array.isArray(parsed?.claims) && parsed.claims.length > 0;
		synthesis = {
			...synthesis,
			...parsed,
			rawAnswer: rawReport.answer || "",
			geminiSources: rawReport.sources || [],
			// Only mark as synthesized if Gemini actually returned structured
			// claims. An empty/minimal response should not block the evidence
			// fallback from running.
			synthesized: hasClaims,
		};
	} catch (error) {
		process.stderr.write(
			`[greedysearch] Final report failed: ${error.message}\n`,
		);
		synthesis.error = error.message;
	}

	// Fallback: when no structured learnings were produced but per-source
	// evidence was extracted successfully, ask Gemini to synthesize a final
	// report directly from the evidence. This rescues runs whose per-round
	// learning prompt failed (e.g. transient Gemini input field rejection)
	// but whose evidence extraction step still captured real data.
	const hasStructuredSynthesis =
		synthesis.synthesized === true &&
		Array.isArray(synthesis.claims) &&
		synthesis.claims.length > 0;
	if (!hasStructuredSynthesis && evidenceItems.length > 0) {
		process.stderr.write(
			"[greedysearch] Falling back to evidence-based synthesis (no per-round learnings).\n",
		);
		try {
			const evidencePrompt = buildSynthesisFromEvidencePrompt(
				query,
				combinedSources,
				questions,
				evidenceItems,
			);
			const rawEvidenceReport = await runGeminiPrompt(evidencePrompt, {
				timeoutMs: 180000,
			});
			const parsedEvidence = reportFields(
				parseGeminiJson(rawEvidenceReport, {}),
			);
			synthesis = {
				...synthesis,
				...parsedEvidence,
				rawAnswer: rawEvidenceReport.answer || synthesis.answer || "",
				geminiSources: rawEvidenceReport.sources || synthesis.geminiSources || [],
				synthesized: true,
				synthesisMode: "evidence_fallback",
			};
		} catch (error) {
			process.stderr.write(
				`[greedysearch] Evidence-based synthesis failed: ${error.message}\n`,
			);
			synthesis.evidenceFallbackError = error.message;
		}
	}

	const finishedAt = new Date().toISOString();
	const durationMs = Date.now() - startMs;
	const qualityScore = qualityHistory.at(-1) || 0;
	fetchedSources = annotateFetchedSourcesWithIds(
		fetchedSources,
		combinedSources,
	);

	// Citation audit + final question reconciliation + deterministic completion floor
	process.stderr.write("PROGRESS:research:audit-citations\n");
	const citationAudit = auditCitations(synthesis.answer || "", combinedSources);

	// Citation URL reachability check
	const citationUrls = await runCitationUrlCheck(combinedSources, citationAudit);

	reconcileQuestionsFromSynthesis(questions, synthesis, citationAudit);
	const floor = computeResearchFloor({
		sources: combinedSources,
		fetchedSources,
		synthesis,
		citationAudit,
		gaps: allGaps,
		questions,
		rounds,
		qualityScore,
		qualityThreshold,
		maxSources: options.maxSources,
	});
	if (floor.floorMet && terminationReason === "max_rounds") {
		terminationReason = "done_floor_met";
	} else if (!floor.floorMet && terminationReason === "quality_threshold") {
		terminationReason = "max_rounds_floor_unmet";
	}

	const manifest = {
		startedAt,
		finishedAt,
		durationMs,
		engines: RESEARCH_ENGINES,
		synthesizer: "gemini",
		rounds: rounds.length,
		actionsRun: totalActionsRun,
		searches: totalSearches,
		fetches: totalFetches,
		sourcesFetched: fetchedSources.filter((s) => s?.contentChars > 100).length,
		engineFailures,
		terminationReason,
		floorMet: floor.floorMet,
	};
	let bundle = null;
	let fetchedFiles;
	if (writeBundle) {
		process.stderr.write("PROGRESS:research:bundle\n");
		try {
			bundle = await writeResearchBundle({
				query,
				rounds,
				sources: combinedSources,
				fetchedSources,
				evidenceItems,
				synthesis,
				citationAudit,
				citationUrls,
				floor,
				manifest,
				allGaps,
				questions,
				outDir: researchOutDir,
			});
			fetchedFiles = bundle.sourceFiles;
			delete bundle.sourceFiles;
		} catch (error) {
			bundle = { error: error.message || String(error) };
			fetchedFiles = await writeResearchSourcesToFiles(fetchedSources);
		}
	} else {
		fetchedFiles = await writeResearchSourcesToFiles(fetchedSources);
	}

	process.stderr.write("PROGRESS:research:done\n");
	progressTracker.finish();

	return {
		query,
		_research: {
			mode: "iterative",
			breadth: options.breadth,
			iterations: options.iterations,
			maxSources: options.maxSources,
			rounds,
			learnings: allLearnings,
			gaps: allGaps,
			evidence: evidenceItems,
			questions,
			questionProgress: questionProgress(questions),
			qualityHistory,
			terminationReason,
			qualityThreshold,
			floor,
			bundle,
			manifest,
		},
		_citationAudit: citationAudit,
		_citationUrls: citationUrls,
		_sources: combinedSources,
		_fetchedSources: fetchedFiles,
		_synthesis: synthesis,
		_confidence: {
			sourcesCount: combinedSources.length,
			fetchedSourceSuccessRate:
				fetchedSources.length > 0
					? Number(
							(
								fetchedSources.filter((source) => source.contentChars > 100).length /
								fetchedSources.length
							).toFixed(2),
						)
					: 0,
			agreementLevel: synthesis.agreement?.level || "mixed",
			floorMet: floor.floorMet,
		},
	};
}
