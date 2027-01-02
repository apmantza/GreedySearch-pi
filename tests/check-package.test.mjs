// scripts/check-package.mjs: the package has what package.json says.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { ROOT, tempDir } from "./helpers.mjs";

const check = (cwd) =>
	spawnSync(process.execPath, [join(ROOT, "scripts", "check-package.mjs")], { cwd, encoding: "utf8" });

function project(fields) {
	const folder = tempDir();
	mkdirSync(join(folder, "src", "test"), { recursive: true });
	for (const file of ["index.ts", "src/a.mjs", "src/test/a.test.mjs"]) writeFileSync(join(folder, file), "");
	writeFileSync(join(folder, "package.json"), JSON.stringify({ name: "a", version: "1.0.0", ...fields }));
	return folder;
}

// Recurrence: the release workflow looked for a folder named "!roam/test/", so the next release would have failed.
test("this package can be released", () => {
	const { status, stderr } = check(ROOT);
	assert.equal(status, 0, stderr);
});

for (const [name, fields, wrong] of [
	["a folder that is left out", { files: ["src/", "!src/test/"] }, ""],
	["a folder that does not exist", { files: ["src/", "extractor/"] }, "missing: extractor/\n"],
	["an extension that is not packed", { files: ["src/"], pi: { extensions: ["./index.ts"] } }, "missing: ./index.ts\n"],
	["an exclusion undone by a later entry", { files: ["!src/test/", "src/"] }, "should be left out: src/test/\n"],
])
	test(name, () => {
		const { status, stderr } = check(project(fields));
		assert.equal(stderr, wrong);
		assert.equal(status, wrong ? 1 : 0);
	});
