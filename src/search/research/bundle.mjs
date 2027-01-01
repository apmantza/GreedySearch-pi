// src/search/research/bundle.mjs — The files a run leaves behind.

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { uniqueStrings } from "./text.mjs";

const DEFAULT_RESEARCH_BUNDLE_ROOT = join(
	process.cwd(),
	".pi",
	"greedysearch-research",
);

function slugifyResearchName(value) {
	const slug = String(value || "research")
		.toLowerCase()
		.replaceAll(/[^a-z0-9]+/g, "-")
		.replaceAll(/^-|-$/g, "")
		.slice(0, 60);
	return slug || "research";
}

export async function writeResearchSourcesToFiles(...args) {
	const { writeSourcesToFiles } = await import("../file-sources.mjs");
	return writeSourcesToFiles(...args);
}

function renderQuestionStatus(questions) {
	if (!questions.length) return "No tracked questions.";
	return questions
		.map((q) => {
			const ids = q.sourceIds?.length ? ` (${q.sourceIds.join(", ")})` : "";
			return `- [${q.status === "closed" ? "x" : " "}] ${q.id}: ${q.question}${ids}`;
		})
		.join("\n");
}

function markdownList(items, fallback = "None recorded.") {
	const unique = uniqueStrings(items);
	return unique.length ? unique.map((item) => `- ${item}`).join("\n") : fallback;
}

/**
 * Write a human-readable provenance sidecar next to the research bundle.
 * Records date, rounds, sources, verification status, and floor results.
 */
export function writeProvenanceSidecar(
	dir,
	{
		query,
		rounds,
		sources,
		fetchedSources,
		citationAudit,
		citationUrls,
		floor,
		manifest,
	},
) {
	const fetchedOk = (fetchedSources || []).filter(
		(s) => s?.contentChars > 100 || s?.fetch?.ok,
	);
	const primarySources = (sources || []).filter((s) =>
		["official-docs", "repo", "maintainer-blog", "academic"].includes(
			String(s?.sourceType || ""),
		),
	);
	const citedIds = new Set(citationAudit?.cited || []);
	const citedSources = (sources || []).filter((s) => citedIds.has(s?.id));

	const lines = [
		`# Provenance: ${query}`,
		"",
		`- **Date:** ${manifest?.startedAt || new Date().toISOString()}`,
		`- **Duration:** ${manifest?.durationMs ? `${(manifest.durationMs / 1000).toFixed(1)}s` : "unknown"}`,
		`- **Mode:** ${manifest?.terminationReason === "simple_single_pass" ? "simple (single-pass)" : "iterative"}`,
		`- **Rounds:** ${manifest?.rounds || rounds?.length || 1}`,
		"",
		"## Sources",
		"",
		`- **Consulted:** ${sources?.length || 0}`,
		`- **Fetched successfully:** ${fetchedOk.length}`,
		`- **Primary sources:** ${primarySources.length}`,
		`- **Cited in report:** ${citedSources.length}`,
		"",
	];

	// Cited source details
	if (citedSources.length > 0) {
		lines.push("### Cited sources", "");
		for (const source of citedSources) {
			const url = source.canonicalUrl || source.finalUrl || source.url || "";
			const fetched = source.fetch?.ok ? "✓" : "✗";
			lines.push(
				`- **${source.id}:** [${source.title || url}](${url}) (${source.sourceType || "unknown"}, fetched: ${fetched})`,
			);
		}
		lines.push("");
	}

	// URL reachability
	if (
		citationUrls &&
		(citationUrls.reachable.length > 0 || citationUrls.dead.length > 0)
	) {
		lines.push("## URL reachability", "");
		if (citationUrls.dead.length > 0) {
			lines.push("");
			lines.push("**Dead links:**");
			for (const d of citationUrls.dead) {
				lines.push(`- ${d.id}: ${d.url} (${d.httpStatus || d.error || "unknown"})`);
			}
		}
		if (citationUrls.reachable.length > 0) {
			lines.push("");
			lines.push(
				`**Reachable:** ${citationUrls.reachable.length}/${citationUrls.reachable.length + citationUrls.dead.length}`,
			);
		}
		lines.push("");
	}

	// Verification status
	const verificationStatus = !citationAudit
		? "NOT CHECKED"
		: citationAudit.ok && (citationUrls?.ok ?? true)
			? "PASS"
			: citationAudit.ok === false
				? "FAIL (missing citations)"
				: "FAIL (dead links)";

	lines.push(
		"## Verification",
		"",
		`- **Citations:** ${citationAudit?.ok ? "PASS" : `FAIL — missing: ${(citationAudit?.missing || []).join(", ")}`}`,
		`- **URL reachability:** ${citationUrls ? (citationUrls.ok ? "PASS" : `FAIL — ${citationUrls.dead.length} dead`) : "SKIPPED"}`,
		`- **Floor:** ${floor?.floorMet ? "PASS" : "PARTIAL"}`,
		`- **Overall:** ${verificationStatus}`,
		"",
	);

	// Floor checks
	if (floor?.checks) {
		lines.push("## Floor checks", "");
		for (const [name, ok] of Object.entries(floor.checks)) {
			lines.push(`- [${ok ? "x" : " "}] ${name}`);
		}
		lines.push("");
	}

	writeFileSync(join(dir, "provenance.md"), lines.join("\n"), "utf8");
}

export async function writeResearchBundle({
	query,
	rounds,
	sources,
	fetchedSources,
	evidenceItems = [],
	synthesis,
	citationAudit,
	floor,
	manifest,
	allGaps = [],
	questions = [],
	citationUrls = null,
	outDir = null,
}) {
	const stamp = new Date().toISOString().replaceAll(/[:.]/g, "-").slice(0, 19);
	const dir =
		outDir ||
		join(DEFAULT_RESEARCH_BUNDLE_ROOT, `${stamp}_${slugifyResearchName(query)}`);
	const reportsDir = join(dir, "reports");
	const sourcesDir = join(dir, "sources");
	const dataDir = join(dir, "data");
	mkdirSync(reportsDir, { recursive: true });
	mkdirSync(sourcesDir, { recursive: true });
	mkdirSync(dataDir, { recursive: true });

	const sourceFiles = await writeResearchSourcesToFiles(
		fetchedSources,
		sourcesDir,
	);
	const gaps = uniqueStrings([
		...allGaps,
		...rounds.flatMap((round) => round.gaps || []),
	]);
	writeFileSync(
		join(dir, "STATUS.md"),
		[
			floor.floorMet ? "STATUS: DONE" : "STATUS: PARTIAL",
			"",
			`Query: ${query}`,
			`Stop reason: ${manifest.terminationReason || "max_rounds"}`,
			"",
			"## Deterministic floor checks",
			...Object.entries(floor.checks).map(
				([name, ok]) => `- [${ok ? "x" : " "}] ${name}`,
			),
			"",
			"## Questions",
			renderQuestionStatus(questions),
			"",
			"## Open gaps",
			markdownList(gaps),
			"",
		].join("\n"),
		"utf8",
	);
	writeFileSync(
		join(dir, "OUTLINE.md"),
		[
			"# Research bundle outline",
			"",
			"- `reports/SUMMARY.md` — final cited report",
			"- `reports/CLAIMS.md` — extracted claims with support/source IDs",
			"- `reports/EVIDENCE.md` — goal-based source evidence",
			"- `reports/GAPS.md` — remaining caveats and uncertainties",
			"- `provenance.md` — human-readable run metadata and verification",
			"- `sources/` — fetched source markdown files",
			"- `data/manifest.json` — machine-readable run metadata",
			"- `data/rounds.json` — per-round actions/learnings/gaps",
			"- `data/sources.json` — ranked source registry",
			"- `data/questions.json` — open/closed question ledger",
			"",
		].join("\n"),
		"utf8",
	);
	writeFileSync(
		join(reportsDir, "SUMMARY.md"),
		String(synthesis.answer || ""),
		"utf8",
	);
	writeFileSync(
		join(reportsDir, "CLAIMS.md"),
		[
			"# Key claims",
			"",
			...(Array.isArray(synthesis.claims) && synthesis.claims.length
				? synthesis.claims.map((claim) => {
						const ids = Array.isArray(claim.sourceIds)
							? claim.sourceIds.join(", ")
							: "";
						return `- ${claim.claim || ""} (${claim.support || "support unknown"}${ids ? `; ${ids}` : ""})`;
					})
				: ["No structured claims were extracted."]),
			"",
		].join("\n"),
		"utf8",
	);
	writeFileSync(
		join(reportsDir, "EVIDENCE.md"),
		[
			"# Extracted evidence",
			"",
			...(evidenceItems.length
				? evidenceItems.map((item) =>
						[
							`## ${item.sourceId || item.url || "Source"}`,
							item.url ? `<${item.url}>` : "",
							item.rational ? `**Rational:** ${item.rational}` : "",
							item.evidence ? `**Evidence:** ${item.evidence}` : "",
							item.summary ? `**Summary:** ${item.summary}` : "",
							"",
						]
							.filter(Boolean)
							.join("\n"),
					)
				: ["No goal-based evidence was extracted."]),
			"",
		].join("\n"),
		"utf8",
	);
	writeFileSync(
		join(reportsDir, "GAPS.md"),
		[
			"# Gaps and caveats",
			"",
			"## Caveats",
			markdownList(synthesis.caveats || []),
			"",
			"## Research gaps",
			markdownList(gaps),
			"",
		].join("\n"),
		"utf8",
	);
	writeFileSync(
		join(dataDir, "manifest.json"),
		JSON.stringify({ ...manifest, floor, citationAudit }, null, 2),
		"utf8",
	);
	writeFileSync(
		join(dataDir, "rounds.json"),
		JSON.stringify(rounds, null, 2),
		"utf8",
	);
	writeFileSync(
		join(dataDir, "sources.json"),
		JSON.stringify(sources, null, 2),
		"utf8",
	);
	writeFileSync(
		join(dataDir, "questions.json"),
		JSON.stringify(questions, null, 2),
		"utf8",
	);
	writeFileSync(
		join(dataDir, "evidence.json"),
		JSON.stringify(evidenceItems, null, 2),
		"utf8",
	);
	writeFileSync(
		join(sourcesDir, "index.md"),
		[
			"# Source index",
			"",
			...sourceFiles.map((source) => {
				const label = source.title || source.url;
				const url = source.finalUrl || source.url;
				const path = source.contentPath ? ` — ${source.contentPath}` : "";
				return `- ${source.id || "?"}: [${label}](${url})${path}`;
			}),
			"",
		].join("\n"),
		"utf8",
	);

	// Provenance sidecar — human-readable run metadata (non-critical)
	try {
		writeProvenanceSidecar(dir, {
			query,
			rounds,
			sources,
			fetchedSources,
			citationAudit,
			citationUrls,
			floor,
			manifest,
		});
	} catch (sidecarError) {
		process.stderr.write(
			`[greedysearch] Provenance sidecar write failed (non-critical): ${sidecarError.message}\n`,
		);
	}

	return {
		dir,
		statusPath: join(dir, "STATUS.md"),
		summaryPath: join(reportsDir, "SUMMARY.md"),
		manifestPath: join(dataDir, "manifest.json"),
		provenancePath: join(dir, "provenance.md"),
		sourceCount: sourceFiles.length,
		sourceFiles,
	};
}
