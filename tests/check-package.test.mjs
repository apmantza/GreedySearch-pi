// scripts/check-package.mjs: the package has what package.json says.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { ROOT, tempDir } from "./helpers.mjs";

// The first two. Recurrence: the release workflow looked for a folder named "!roam/test/", so the next release would
// have failed.
for (const [name, fields, packed, wrong] of [
	["a folder that is left out", { files: ["src/", "!src/test/"] }, ["src/a.mjs"], ""],
	["an exclusion that does not work", { files: ["src/", "!src/test/"] }, ["src/a.mjs", "src/test/b.mjs"], "should be left out: src/test/\n"],
	["a folder that does not exist", { files: ["src/", "extractor/"] }, ["src/a.mjs"], "missing: extractor/\n"],
	["an extension that is packed", { pi: { extensions: ["./index.ts"] } }, ["index.ts"], ""],
	["an extension that is not", { pi: { extensions: ["./index.ts"] } }, ["src/index.ts"], "missing: ./index.ts\n"],
])
	test(name, () => {
		const cwd = tempDir();
		writeFileSync(join(cwd, "package.json"), JSON.stringify(fields));
		const { status, stderr } = spawnSync(process.execPath, [join(ROOT, "scripts", "check-package.mjs")], {
			cwd,
			encoding: "utf8",
			input: JSON.stringify([{ files: packed.map((path) => ({ path })) }]),
		});
		assert.equal(stderr, wrong);
		assert.equal(status, wrong ? 1 : 0);
	});
