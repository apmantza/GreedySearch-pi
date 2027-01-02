// src/search/fetch-source.mjs: how a source is read, and which addresses are refused. Chrome and the network are stand-ins.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { test } from "node:test";
import { pdf, projectCopy } from "./helpers.mjs";

const copy = projectCopy("src");
writeFileSync(
	copy.path("src", "search", "chrome.mjs"),
	`export const opened = [];
	export let endsAt;
	export const redirectTo = (url) => { endsAt = url; };
	export const openNewTab = async () => "tab";
	export const closeTab = async () => {};
	export const cdp = async ([command, , what]) => {
		if (command === "nav") opened.push(what);
		if (command !== "eval") return "";
		return what.includes("readyState") ? "true" : JSON.stringify({ title: "t", content: "seen in Chrome", url: endsAt ?? opened.at(-1) });
	};`,
);
const chrome = await copy.load("src", "search", "chrome.mjs");
const { fetchSourceContent } = await copy.load("src", "search", "fetch-source.mjs");

/** Reads `url`, which answers with this. */
async function read(url, { type = "text/html", body = "", endsAt = url, chromeEndsAt } = {}) {
	chrome.opened.length = 0;
	chrome.redirectTo(chromeEndsAt);
	const asked = [];
	globalThis.fetch = async (address) => {
		asked.push(address);
		const response = new Response(body, { headers: { "content-type": type } });
		return Object.defineProperty(response, "url", { value: endsAt });
	};
	const source = await fetchSourceContent(url);
	return { source, asked, opened: [...chrome.opened] };
}
const PAPER = pdf(["Attention is all you need"]);

// Recurrence: these were refused over HTTP, and then opened in Chrome, which is on the user's network.
for (const url of ["http://192.168.1.1/admin", "http://localhost:8080/secret.pdf"])
	test(`a private address is not read: ${url}`, async () => {
		const { source, asked, opened } = await read(url, { type: "application/pdf", body: PAPER });
		assert.match(source.error, /^Blocked/);
		assert.ok(!source.content);
		assert.deepEqual([...asked, ...opened], []);
	});

test("nor is one that a page redirects to", async () => {
	const { source, opened } = await read("https://a.test/", { endsAt: "http://10.0.0.1/" });
	assert.match(source.error, /^Blocked/);
	assert.deepEqual(opened, []);
});

// Recurrence: only pages were checked for this, not PDFs.
test("nor one that a PDF redirects to", async () => {
	const { source, opened } = await read("https://a.test/a.pdf", { type: "application/pdf", body: PAPER, endsAt: "http://10.0.0.1/a.pdf" });
	assert.match(source.error, /^Blocked/);
	assert.ok(!source.content);
	assert.deepEqual(opened, []);
});

test("nor one that only Chrome is redirected to", async () => {
	const { source, opened } = await read("https://a.test/", { type: "image/png", chromeEndsAt: "http://10.0.0.1/" });
	assert.deepEqual(opened, ["https://a.test/"]);
	assert.match(source.error, /^Blocked/);
	assert.ok(!source.content);
});

test("what HTTP can't read is opened in Chrome", async () =>
	assert.equal((await read("https://a.test/", { type: "image/png" })).source.content, "seen in Chrome"));

// Recurrence: arXiv's links don't end in .pdf, so its papers were opened in Chrome, which shows a PDF without text.
for (const url of ["https://arxiv.org/pdf/1706.03762", "https://a.test/paper.pdf"])
	test(`a PDF is read as one: ${url}`, async () => {
		const { source, opened } = await read(url, { type: "application/pdf", body: PAPER });
		assert.match(source.content, /Attention is all you need/);
		assert.equal(source.pages, 1);
		assert.deepEqual(opened, []);
	});
