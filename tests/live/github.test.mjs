// Reading pages from the real GitHub, without a browser.
import assert from "node:assert/strict";
import { test } from "node:test";
import { fetchSourceHttp } from "../../src/fetcher.mjs";
import { fetchGitHubContent } from "../../src/github.mjs";

const README = "https://github.com/expressjs/express/blob/master/Readme.md";

test("GitHub: a repository's front page, with its files", async () => {
	const page = await fetchGitHubContent("https://github.com/expressjs/express");
	assert.ok(page.ok, page.error);
	assert.ok(page.content.length > 100);
	assert.ok(page.tree.length > 0);
});
test("GitHub: one file", async () => {
	const page = await fetchGitHubContent(README);
	assert.ok(page.ok, page.error);
	assert.ok(page.content.length > 100);
});
test("GitHub: one file, through the fetcher for all sources", async () => {
	const page = await fetchSourceHttp(README);
	assert.ok(page.ok, page.error);
	assert.ok(page.markdown.length > 100);
});
test("GitHub: a repository that doesn't exist is an error, not a crash", async () => {
	const page = await fetchGitHubContent("https://github.com/this-owner-does-not-exist-xyz/no-repo-here");
	assert.equal(page.ok, false);
	assert.ok(page.error);
});
