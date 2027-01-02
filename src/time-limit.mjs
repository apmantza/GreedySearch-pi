// src/time-limit.mjs — How long a search may take
//
// src/search-bin.mjs stops a search at this limit, and then all of its answers are lost. So the search itself
// (bin/search.mjs) ends each step in time to give the answers it has. Research has no clock of its own: only the searches
// it starts do.

const DEFAULT_MS = 5 * 60 * 1000;

/** For what comes after the engines: reading the sources, and combining the answers. */
export const KEEP_FOR_ANSWER_MS = 60_000;
/** The least worth giving an engine that is asked again. */
export const SHORTEST_TRY_MS = 30_000;
/** For closing the tabs and writing the result. */
export const KEEP_FOR_END_MS = 10_000;

export function timeLimitMs() {
	const set = Number.parseInt(process.env.GREEDY_SEARCH_TIMEOUT_MS || "", 10);
	return set > 0 ? set : DEFAULT_MS;
}

let end = Number.POSITIVE_INFINITY;

export function startClock() {
	end = Date.now() + timeLimitMs();
}

/** Without end until the clock has started. */
export const timeLeftMs = () => end - Date.now();

/** Whether an engine can be asked once more, with time to spare for the answer. */
export const timeForAnotherTry = () =>
	timeLeftMs() >= KEEP_FOR_ANSWER_MS + SHORTEST_TRY_MS;
