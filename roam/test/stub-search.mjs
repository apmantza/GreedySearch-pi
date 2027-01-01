// Stands in for bin/search.mjs in search.test.ts: the real one needs Chrome and live sites. It logs what it was
// started with and when it ended, and writes a file the way the CLI does (under its own working folder).
import { spawn } from "node:child_process";
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { takeTurn } from "../src/search/turn.mjs";

let query = "";
for await (const chunk of process.stdin) query += chunk;
const log = (event) =>
	appendFileSync(process.env.STUB_LOG, `${JSON.stringify({ event, query, args: process.argv.slice(2), cwd: process.cwd() })}\n`);

await takeTurn({ port: Number(process.env.STUB_TURN_PORT) });
console.error("PROGRESS:turn:start");
log("start");
process.on("SIGTERM", () => {
	log("killed");
	process.exit(143);
});
if (query === "fails") {
	console.error("no engine answered");
	process.exit(1);
}
// Like the CLI's extractors: a process of its own, which a signal to this one alone does not reach.
if (query.startsWith("slow with extractor")) {
	const late = `setTimeout(() => require("fs").appendFileSync(process.env.STUB_LOG, '{"event":"end","query":"extractor"}\\n'), 700)`;
	spawn(process.execPath, ["-e", late], { stdio: "pipe" });
}
// What the real CLI prints, with exit code 0, when it got no answer.
const unanswered = {
	"all fail": { google: { error: "timed out" }, gemini: { error: "no input" }, _sources: [] },
	"one fails": { google: { error: "timed out" }, gemini: { answer: "yes" }, _sources: [] },
	"engine fails": { query, error: "timed out" },
	// As the CLI has it with --synthesize: merged sources have a canonicalUrl and no url.
	synthesis: {
		google: { query, url: "https://g.test/", answer: "yes", sources: [{ url: "https://a.test/", title: "A" }] },
		gemini: { error: "timed out" },
		_sources: [{ id: "S1", canonicalUrl: "https://a.test/", title: "A", domain: "a.test", engines: ["google"], fetch: { ok: true, status: null, snippet: "a" } }],
		_fetchedSources: [{ id: "S1", contentPath: "s1.md" }],
		_synthesis: { answer: "Yes [S1].", agreement: { level: "high", summary: "Both say so." }, differences: ["One is brief."], claims: [{ claim: "Yes", support: "strong", sourceIds: ["S1"] }] },
	},
	"needs a person": { query, error: "blocked", _needsHumanVerification: { engines: ["chatgpt"], message: "Solve it." } },
}[query];
if (unanswered) {
	console.log(JSON.stringify(unanswered));
	process.exit(0);
}
const dir = join(process.cwd(), ".pi", "greedysearch-sources");
mkdirSync(dir, { recursive: true });
const contentPath = join(dir, "s1.md");
writeFileSync(contentPath, query);
setTimeout(
	() => {
		log("end");
		console.log(JSON.stringify({ answer: `about ${query}`, _sources: [{ id: "S1", contentPath }] }));
	},
	query.startsWith("slow") ? 1500 : 0,
);
