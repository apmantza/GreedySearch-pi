// Sources: their order, their ids, and whether the report's citations hold up.
import assert from "node:assert/strict";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { test } from "node:test";
import { isPrivateUrl } from "../src/fetcher.mjs";
import { writeProvenanceSidecar } from "../src/search/research/bundle.mjs";
import { auditCitations, checkCitationUrls, runCitationUrlCheck } from "../src/search/research/citations.mjs";
import { dedupeFetchedSources, dedupeSources } from "../src/search/research/evidence.mjs";
import { buildSourceRegistry } from "../src/search/sources.mjs";
import { tempDir } from "./helpers.mjs";

// ── Order ──

test("source ranking: docs outrank multi-engine Facebook/social source", () => {
	const domains = buildSourceRegistry(
		{
			perplexity: {
				sources: [
					{ title: "Facebook post", url: "https://facebook.com/groups/x/posts/1" },
					{ title: "Official docs", url: "https://docs.example.com/lightpanda" },
				],
			},
			chatgpt: {
				sources: [
					{ title: "Facebook mirror", url: "https://www.facebook.com/groups/x/posts/1" },
					{ title: "Project", url: "https://example.com/lightpanda" },
				],
			},
		},
		"Lightpanda browser documentation",
	).map(({ domain }) => domain);
	assert.ok(domains.includes("facebook.com") && domains.includes("docs.example.com"), `${domains}`);
	assert.ok(domains.indexOf("docs.example.com") < domains.indexOf("facebook.com"), `${domains}`);
});
test("source ranking: semantic-scholar sources are indexed as academic", () => {
	const [source] = buildSourceRegistry(
		{
			"semantic-scholar": {
				sources: [
					{
						title: "Chain of Thought Prompting Elicits Reasoning in Large Language Models",
						url: "https://arxiv.org/pdf/2201.11903.pdf",
					},
				],
			},
		},
		"large language models",
	);
	assert.ok(source.engines.includes("semantic-scholar"));
	assert.equal(source.sourceType, "academic");
});
// Recurrence: x.com came first here. Its score is high (Google's first result, and "x" is in "context"), so the
// penalty alone isn't enough: social sources are also moved below the others after sorting.
test("source ranking: social sources are demoted below academic even with a higher composite score", () => {
	const [first] = buildSourceRegistry(
		{
			google: {
				sources: [
					{ title: "Redis on X", url: "https://x.com/Redisinc/status/123" },
					{ title: "Self-Route paper", url: "https://arxiv.org/abs/2407.16833" },
				],
			},
		},
		"retrieval augmented generation vs long context LLMs for factual accuracy and hallucination reduction",
	);
	assert.equal(first.domain, "arxiv.org");
	assert.notEqual(first.sourceType, "social");
});

// ── Ids ──

test("research sources: canonical URLs keep stable citation IDs across rounds", () => {
	const source = (id, canonicalUrl, rank, smartScore, sourceType = "website") => ({
		id,
		canonicalUrl,
		domain: new URL(canonicalUrl).hostname.replace("www.", ""),
		engines: ["google"],
		engineCount: 1,
		sourceType,
		perEngine: { google: { rank } },
		smartScore,
	});
	const turnstile = "https://www.cloudflare.com/products/turnstile";
	const first = dedupeSources([
		[],
		[
			source("S1", turnstile, 1, 3),
			source("S2", "https://www.browserless.io/blog/turnstile-bypass", 2, 0),
		],
	]);
	const second = dedupeSources([
		first,
		[
			source(
				"S1",
				"https://developers.cloudflare.com/bots/additional-configurations/ja3-ja4-fingerprint",
				1,
				13,
				"official-docs",
			),
		],
	]);
	const idIn = (sources) =>
		sources.find(({ canonicalUrl }) => canonicalUrl.includes("/products/turnstile")).id;
	assert.equal(idIn(second), idIn(first));
	assert.equal(new Set(second.map(({ id }) => id)).size, second.length);
});
test("research fetched sources: distinct URLs survive stale ID collisions", () => {
	const fetched = dedupeFetchedSources([
		{
			id: "S1",
			url: "https://www.cloudflare.com/products/turnstile",
			content: "turnstile ".repeat(100),
			contentChars: 1000,
		},
		{
			id: "S1",
			url: "https://developers.cloudflare.com/bots/ja4",
			content: "ja4 ".repeat(100),
			contentChars: 400,
		},
	]);
	assert.equal(fetched.length, 2);
});

// ── Citations ──

const content = "x".repeat(200);
const sources = [
	{ id: "S1", title: "React docs", fetch: { ok: true }, content },
	{ id: "S2", title: "MDN", fetch: { ok: true }, content },
	{ id: "S3", title: "Stack Overflow", fetch: { ok: false } },
];
const good = auditCitations(
	"React hooks are powerful [S1]. See also [S2] for details.",
	sources,
);
test("citation audit: extracts S1, S2 from answer text", () => {
	assert.ok(good.cited.includes("S1"));
	assert.ok(good.cited.includes("S2"));
});
test("citation audit: ok=true when all cited sources exist", () => assert.ok(good.ok));
test("citation audit: no missing citations", () => assert.deepEqual(good.missing, []));
test("citation audit: missing citation detected", () => {
	const audit = auditCitations("See reference [S9] for details.", sources);
	assert.ok(!audit.ok);
	assert.ok(audit.missing.length > 0);
});
test("citation audit: unfetched source flagged", () =>
	assert.ok(auditCitations("Info from [S3] confirms this.", sources).unfetched.includes("S3")));
test("citation audit: no citations = ok", () => {
	const audit = auditCitations("This is a plain answer with no citations.", sources);
	assert.ok(audit.ok);
	assert.deepEqual(audit.cited, []);
});
test("citation audit: empty input handled", () => {
	const audit = auditCitations("", []);
	assert.ok(audit.ok);
	assert.deepEqual(audit.cited, []);
});

const mixed = auditCitations("Refs: [S1] [S2] [S5].", [
	{ id: "S1", title: "Source 1", content },
	{ id: "S2", title: "Source 2" },
]);
test("citation audit: multiple citation IDs extracted", () => {
	for (const id of ["S1", "S2", "S5"]) assert.ok(mixed.cited.includes(id), id);
});
test("citation audit: S2 flagged as unfetched (no content)", () =>
	assert.ok(mixed.unfetched.includes("S2")));
test("citation audit: does not invent an F# alias for an S# citation", () => {
	const audit = auditCitations("Turnstile is documented [S1].", [
		{ id: "S1", title: "Turnstile", fetch: { ok: true } },
	]);
	assert.deepEqual(audit.cited, ["S1"]);
	assert.deepEqual(audit.unfetched, []);
});

test("checkCitationUrls: empty sources returns ok", async () => {
	const result = await checkCitationUrls([]);
	assert.ok(result.ok);
	assert.deepEqual(result.reachable, []);
});
test("checkCitationUrls: non-HTTP URLs are skipped", async () => {
	const result = await checkCitationUrls([
		{ id: "S1", url: "ftp://example.com/file" },
		{ id: "S2", url: "not-a-url" },
	]);
	assert.ok(result.ok);
	assert.equal(result.skipped.length, 2);
	assert.deepEqual(result.reachable, []);
});
test("checkCitationUrls: concurrency=0 does not infinite loop", async () => {
	const server = createServer((_, response) => response.end());
	await once(server.listen(0, "127.0.0.1"), "listening");
	const url = `http://127.0.0.1:${server.address().port}/`;
	const result = await checkCitationUrls([{ id: "S1", url }], { concurrency: 0, timeoutMs: 2000 });
	server.close();
	assert.equal(result.reachable.length, 1);
});
test("runCitationUrlCheck: empty sources returns ok", async () =>
	assert.ok((await runCitationUrlCheck([])).ok));

test("writeProvenanceSidecar: writes provenance.md with query and sources", () => {
	const dir = tempDir();
	writeProvenanceSidecar(dir, {
		query: "test query",
		rounds: [{ round: 1, actions: [], learnings: [], gaps: [] }],
		sources: [{ id: "S1", title: "Test Source" }],
		fetchedSources: [{ id: "S1", contentChars: 500 }],
		citationAudit: { ok: true, cited: ["S1"], missing: [], unfetched: [] },
		citationUrls: { reachable: [], dead: [], skipped: [], ok: true },
		floor: { floorMet: true, checks: { citationsPresent: true } },
		manifest: {
			startedAt: "2026-01-01",
			finishedAt: "2026-01-01",
			durationMs: 1000,
		},
	});
	const written = readFileSync(join(dir, "provenance.md"), "utf8");
	assert.match(written, /test query/);
	assert.match(written, /S1/);
});

// ── Addresses on the user's own network are never fetched ──

for (const [name, url, blocked] of [
	["decimal-IP loopback obfuscation", "http://2130706433/", true],
	["hex-IP loopback obfuscation", "http://0x7f000001/", true],
	["octal-IP loopback obfuscation", "http://0177.0.0.1/", true],
	["IPv4-mapped IPv6 loopback (dotted form)", "http://[::ffff:127.0.0.1]/", true],
	["IPv4-mapped IPv6 loopback (hex-group form)", "http://[::ffff:7f00:1]/", true],
	["plain IPv6 loopback", "http://[::1]/", true],
	["ordinary hostname", "https://example.com/", false],
	["ordinary public IPv4", "https://93.184.216.34/", false],
])
	test(`isPrivateUrl: ${name}`, () => assert.equal(isPrivateUrl(url).blocked, blocked));
