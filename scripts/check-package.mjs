// scripts/check-package.mjs — Does the npm package have what package.json says it has?
//
// Used by CI and by the release workflow. Catches a typo in "files" or "pi.extensions", which npm accepts in silence.

import { execSync } from "node:child_process";
import { readFileSync } from "node:fs";

const { files = [], pi = {} } = JSON.parse(readFileSync("package.json", "utf8"));
const [{ files: packed }] = JSON.parse(
	execSync("npm pack --dry-run --json --ignore-scripts", { encoding: "utf8" }),
);

const has = (entry) => {
	const path = entry.replace(/^\.\//, "");
	return packed.some((file) => file.path === path || (path.endsWith("/") && file.path.startsWith(path)));
};
// A leading ! in "files" leaves something out.
const wrong = [
	...[...files, ...(pi.extensions ?? [])]
		.filter((entry) => !entry.startsWith("!") && !has(entry))
		.map((entry) => `missing: ${entry}`),
	...files
		.filter((entry) => entry.startsWith("!") && has(entry.slice(1)))
		.map((entry) => `should be left out: ${entry.slice(1)}`),
];
for (const line of wrong) console.error(line);
if (wrong.length > 0) process.exit(1);
console.log(`The package has everything that package.json lists (${packed.length} files)`);
