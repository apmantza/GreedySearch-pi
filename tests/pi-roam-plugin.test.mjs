// The Pi Roam plugin's manifest against the package it ships in. The plugin's own tests need Node 26 and
// Pi Roam: `npm run test:pi-roam`.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";

const read = (path) => JSON.parse(readFileSync(new URL(`../${path}`, import.meta.url), "utf8"));

// A release that bumps package.json alone: Pi Roam refuses to install a plugin whose two versions differ.
test("roam/plugin.json has the package's version", () => {
	assert.equal(read("roam/plugin.json").version, read("package.json").version);
});

// Pi Roam finds the plugin through chord.plugins, and builds roam/ into a script that can't locate the search CLI
// itself: without the package kept external and ./search-bin exported, the plugin doesn't load.
test("package.json declares the plugin and serves it the search CLI", async () => {
	const { name, chord, exports } = read("package.json");
	assert.deepEqual(chord, { plugins: ["roam"], external: [name] });
	const { SEARCH_BIN } = await import(new URL(`../${exports["./search-bin"]}`, import.meta.url));
	assert.ok(existsSync(SEARCH_BIN), SEARCH_BIN);
});
