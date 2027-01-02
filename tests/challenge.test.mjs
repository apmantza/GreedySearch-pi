// Waiting for somebody to solve a challenge. The pages below have the markers of the real ones, seen on 2027-01-02.
//
// Recurrence: for Perplexity and Semantic Scholar it looked for Cloudflare's cookies in `document.cookie`. They are
// httpOnly, so it always waited until the time was up, and a solved challenge didn't help.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { test } from "node:test";
import { JSDOM } from "jsdom";
import { projectCopy } from "./helpers.mjs";

const copy = projectCopy("src");
writeFileSync(
	copy.path("src", "search", "chrome.mjs"),
	`export let looks = 0;
	let pages;
	export const show = (...next) => { looks = 0; pages = next; };
	export const cdp = async ([, , code]) => {
		const page = pages[Math.min(looks++, pages.length - 1)];
		if (!page) throw new Error("Inspected target navigated or closed");
		return String(page.eval(code));
	};`,
);
const chrome = await copy.load("src", "search", "chrome.mjs");
const { waitForChallengeCleared } = await copy.load("src", "search", "challenge-detect.mjs");

const page = (html) => new JSDOM(html, { runScripts: "dangerously" }).window;
const field = (answer) => `<input type="hidden" name="cf-turnstile-response" value="${answer}">`;
const CHALLENGE = page(`<title>Just a moment...</title><script>window._cf_chl_opt = {}</script>${field("")}`);
const LOADING = page("<title>Just a moment...</title><script>window._cf_chl_opt = {}</script>");
const CHECKBOX = page(`<form>${field("")}</form>`);
const TICKED = page(`<form>${field("XXXX.DUMMY.TOKEN")}</form>`);
const CHAT = page("<title>ChatGPT</title><textarea></textarea>");
const NAVIGATING = null;

const wait = (...pages) => {
	chrome.show(...pages);
	return waitForChallengeCleared("tab", { waitMs: 60, lookEveryMs: 5 });
};
for (const [name, pages, solved] of [
	["a challenge page that gives way to the chat", [CHALLENGE, CHALLENGE, NAVIGATING, CHAT], true],
	["a checkbox that gets ticked", [CHECKBOX, TICKED], true],
	["a challenge page that stays", [CHALLENGE], false],
	["a challenge page whose checkbox has not loaded", [LOADING], false],
	["a checkbox that stays empty", [CHECKBOX], false],
])
	test(name, async () => {
		assert.equal(await wait(...pages), solved);
		assert.ok(chrome.looks >= pages.length, `looked ${chrome.looks} times`);
	});

test("it ends sooner when the search has less time than that", async () => {
	chrome.show(CHALLENGE);
	const started = Date.now();
	assert.equal(await waitForChallengeCleared("tab", { waitMs: 60_000, atMostMs: 20, lookEveryMs: 5 }), false);
	assert.ok(Date.now() - started < 5000);
});
