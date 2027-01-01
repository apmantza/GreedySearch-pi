// Stands in for bin/search.mjs in search.test.ts: the real one needs Chrome and live sites. It logs what it was
// started with and when it ended, and writes a file the way the CLI does (under its own working folder).
import { spawn } from "node:child_process";
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

let query = "";
for await (const chunk of process.stdin) query += chunk;
const log = (event) =>
	appendFileSync(process.env.STUB_LOG, `${JSON.stringify({ event, query, args: process.argv.slice(2), cwd: process.cwd() })}\n`);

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
if (query === "slow with extractor") {
	const late = `setTimeout(() => require("fs").appendFileSync(process.env.STUB_LOG, '{"event":"end","query":"extractor"}\\n'), 700)`;
	spawn(process.execPath, ["-e", late], { stdio: "pipe" });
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
