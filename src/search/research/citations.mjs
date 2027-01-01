// src/search/research/citations.mjs — Whether the report's citations are real and their links work.

/**
 * Audit citations in the final answer against known sources.
 * Extracts source IDs (e.g. "S1", "S2") from the answer text and verifies
 * each maps to a valid source with fetch data.
 */
export function auditCitations(answer, sources) {
	if (!answer || !Array.isArray(sources)) {
		return {
			cited: [],
			missing: [],
			unfetched: [],
			ok: true,
		};
	}

	// Extract exactly the IDs written by the synthesizer. Do not invent an F#
	// alias for every S#: the phantom alias made fetched citations fail the floor.
	const idPattern = /\b([SF])(\d+)\b/g;
	const citedIds = new Set();
	let match = idPattern.exec(answer);
	while (match !== null) {
		citedIds.add(`${match[1]}${match[2]}`);
		match = idPattern.exec(answer);
	}

	// Also check for "recommendedSources" or "sources" array in synthesis
	// Build lookup map
	const sourceMap = new Map();
	for (const source of sources) {
		const id = source?.id;
		if (id) {
			sourceMap.set(id, source);
		}
	}

	// Check each cited ID
	const cited = Array.from(citedIds);
	const missing = [];
	const unfetched = [];

	for (const id of cited) {
		const source = sourceMap.get(id);
		if (!source) {
			// Try matching by index: S1 -> sources[0]
			const indexMatch = id.match(/^(S|F)(\d+)$/);
			if (indexMatch) {
				const idx = parseInt(indexMatch[2], 10) - 1;
				if (idx >= 0 && idx < sources.length) {
					const matched = sources[idx];
					if (matched) {
						// Check if source was fetched successfully
						const fetchOk =
							matched.fetch?.ok ||
							(matched.content && matched.content.length > 100) ||
							(matched.contentChars && matched.contentChars > 100);
						if (!fetchOk) {
							unfetched.push(id);
						}
						continue;
					}
				}
			}
			missing.push(id);
		} else {
			// Source exists but check if it was fetched
			const fetchOk =
				source.fetch?.ok ||
				(source.content && source.content.length > 100) ||
				(source.contentChars && source.contentChars > 100);
			if (!fetchOk) {
				unfetched.push(id);
			}
		}
	}

	return {
		cited,
		missing,
		unfetched,
		ok: missing.length === 0,
	};
}

/**
 * Check reachability of cited source URLs via HEAD requests.
 * Returns { reachable, dead, skipped } with per-URL status.
 */
export async function checkCitationUrls(
	sources,
	{ timeoutMs = 6000, concurrency = 4 } = {},
) {
	const safeConcurrency = Math.max(1, Math.floor(concurrency || 1));
	const citedSources = (sources || []).filter(
		(s) => s?.id && (s?.canonicalUrl || s?.finalUrl || s?.url),
	);
	if (citedSources.length === 0) {
		return { reachable: [], dead: [], skipped: [], ok: true };
	}

	const reachable = [];
	const dead = [];
	const skipped = [];
	const results = new Array(citedSources.length);
	let nextIndex = 0;

	async function worker() {
		while (true) {
			const i = nextIndex++;
			if (i >= citedSources.length) return;

			const source = citedSources[i];
			try {
				const url =
					source.fetch?.finalUrl ||
					source.canonicalUrl ||
					source.finalUrl ||
					source.url;
				if (!url) {
					results[i] = { id: source.id, url: "", status: "skipped" };
					continue;
				}

				try {
					const parsed = new URL(url);
					if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
						results[i] = { id: source.id, url, status: "skipped" };
						continue;
					}
				} catch {
					results[i] = { id: source.id, url, status: "skipped" };
					continue;
				}

				try {
					const controller = new AbortController();
					const timer = setTimeout(() => controller.abort(), timeoutMs);
					try {
						const response = await fetch(url, {
							method: "HEAD",
							redirect: "follow",
							signal: controller.signal,
							headers: {
								"User-Agent":
									"Mozilla/5.0 (compatible; GreedySearch/2.0; +https://github.com/apmantza/greedysearch-pi)",
							},
						});
						clearTimeout(timer);
						const ok = response.status >= 200 && response.status < 400;
						const botProtectedOrHeadlessHost = [401, 403, 405, 429].includes(
							response.status,
						);
						let status = "dead";
						if (ok) status = "reachable";
						else if (botProtectedOrHeadlessHost) status = "skipped";
						results[i] = {
							id: source.id,
							url,
							status,
							httpStatus: response.status,
							reason: botProtectedOrHeadlessHost
								? "bot-protected-or-head-disallowed"
								: undefined,
						};
					} catch (fetchError) {
						clearTimeout(timer);
						results[i] = {
							id: source.id,
							url,
							status: "dead",
							error: fetchError.name === "AbortError" ? "timeout" : fetchError.message,
						};
					}
				} catch (error) {
					results[i] = {
						id: source.id,
						url,
						status: "dead",
						error: error.message,
					};
				}
			} catch (error) {
				results[i] = {
					id: "?",
					url: "",
					status: "dead",
					error: error?.message || "unknown",
				};
			}
		}
	}

	const workerCount = Math.min(citedSources.length, safeConcurrency);
	await Promise.all(Array.from({ length: workerCount }, () => worker()));

	for (const value of results) {
		if (value.status === "reachable") reachable.push(value);
		else if (value.status === "dead") dead.push(value);
		else skipped.push(value);
	}

	return {
		reachable,
		dead,
		skipped,
		ok: dead.length === 0,
	};
}

/**
 * Shared orchestration: run citation URL check with logging.
 * Used by both runResearchMode() and runSimpleResearchMode() to avoid
 * duplicating the try/catch/logging block.
 */
export async function runCitationUrlCheck(
	combinedSources,
	citationAudit = null,
) {
	process.stderr.write("PROGRESS:research:check-urls\n");
	try {
		const citedIds = new Set(citationAudit?.cited || []);
		const sourcesToCheck = citedIds.size
			? (combinedSources || []).filter((source) => citedIds.has(source?.id))
			: combinedSources;
		const citationUrls = await checkCitationUrls(sourcesToCheck, {
			timeoutMs: 6000,
			concurrency: 4,
		});
		if (!citationUrls.ok) {
			process.stderr.write(
				`[greedysearch] ${citationUrls.dead.length} dead citation URL(s) detected\n`,
			);
		}
		return citationUrls;
	} catch (error) {
		process.stderr.write(
			`[greedysearch] URL reachability check failed: ${error.message}\n`,
		);
		return null;
	}
}
