// Waiting for the answer, and reading its sources, on ChatGPT's signed-out page.
import assert from "node:assert/strict";
import { test } from "node:test";
import { JSDOM } from "jsdom";
import { OPEN_ANSWER_MENU, readSources, waitForAnonymousAnswer, waitForInput } from "../extractors/chatgpt-page.mjs";

const wait = (html, timeoutMs) =>
	new JSDOM(html, { runScripts: "outside-only" }).window.eval(waitForAnonymousAnswer(timeoutMs));

const question = '<li data-message-role="user">What is Docker?</li>';
const answer = '<li data-message-role="assistant">A container tool.</li>';
// As ChatGPT sent it on 2027-01-01, in another language.
const gate =
	'<section data-conversation-gate-panel="" data-gate-kind="force_login" role="alert"><strong>Jetzt anmelden</strong></section>';
// On every signed-out page, also on those that answer.
const nav = '<a href="/auth/login">Log in</a><p hidden role="alert">Email is not valid.</p>';

// Recurrence: this took the full 50s and was reported as "anonymous response did not render".
test("ChatGPT: a sign-in gate ends the wait at once", async () => {
	const started = Date.now();
	assert.equal((await wait(nav + gate, 3000)).reason, "login-required");
	assert.ok(Date.now() - started < 1000);
});
test("ChatGPT: the login links of a page that answers are no gate", async () => {
	const result = await wait(nav + question + answer, 3000);
	assert.ok(result.done);
	assert.equal(result.body, "A container tool.");
});
test("ChatGPT: no answer and no gate is no response", async () =>
	assert.equal((await wait(nav + question, 100)).reason, "no-response"));

// As ChatGPT sent it on 2027-01-02, without the styling.
const button = (icon) => `<button id="${icon}"><svg><use href="#lightweight-conversation-${icon}"></use></svg></button>`;
const cited = (menu) =>
	`<li data-message-role="assistant">See <a href="https://a.example/in-answer"> The
	answer </a>${button("more")}<div popover>${menu}</div></li>`;
const panel = `<dialog><article data-assistant-sources-dialog><ol>
	<li><a href="https://a.example/releases?utm_source=chatgpt.com"><span><span><span aria-hidden="true"><img></span><span>Node.js Releases</span></span><strong>Node.js</strong></span></a></li>
	<li><a href="https://b.example/repo"><span><span><span aria-hidden="true"><img></span><span>GitHub</span></span><strong>Releases · nodejs/node</strong><span>December 23, 2026</span></span></a></li>
</ol></article></dialog>`;
function page(html, clicksNeeded = 1) {
	const { window } = new JSDOM(html, { runScripts: "outside-only" });
	window.Element.prototype.scrollIntoView = () => {};
	// Nothing in the menu has a size until its button opens it.
	let clicks = 0;
	window.document.getElementById("more").onclick = () => clicks++;
	window.Element.prototype.getBoundingClientRect = () => ({ x: 10, y: 20, width: clicks >= clicksNeeded ? 100 : 0, height: 40 });
	return window;
}

// Recurrence: every signed-out answer came back with no sources, also when it cited six pages.
test("ChatGPT: opens the answer's menu, and says where its sources entry is", async () => {
	assert.equal(await page(cited(button("share") + button("sources"))).eval(OPEN_ANSWER_MENU), "60,40");
});
// Recurrence: on 2027-01-02 the first click came too early in every search, and the panel stayed closed.
test("ChatGPT: clicks the menu button again when it was not ready", async () =>
	assert.equal(await page(cited(button("sources")), 3).eval(OPEN_ANSWER_MENU), "60,40"));
test("ChatGPT: an answer without sources has nothing to open", async () =>
	assert.equal(await page(cited(button("share"))).eval(OPEN_ANSWER_MENU), ""));
test("ChatGPT: reads the source panel, then the links in the answer", async () => {
	const window = page(nav + cited(""));
	setTimeout(() => window.document.body.insertAdjacentHTML("beforeend", panel), 100);
	assert.deepEqual(JSON.parse(await window.eval(readSources(3000))), [
		{ title: "Node.js Releases", url: "https://a.example/releases?utm_source=chatgpt.com" },
		{ title: "Releases · nodejs/node", url: "https://b.example/repo" },
		{ title: "The answer", url: "https://a.example/in-answer" },
	]);
});
test("ChatGPT: a panel that does not open still leaves the links in the answer", async () =>
	assert.deepEqual(JSON.parse(await page(cited("")).eval(readSources(50))).map(({ url }) => url), ["https://a.example/in-answer"]));

// Recurrence: each signed-out question first waited 8 seconds for the box that only signed-in pages have.
test("ChatGPT: whichever box for the question comes first is used", async () => {
	const box = (state) => `<form><textarea name="prompt"></textarea><button aria-label="Send message" ${state}></button></form>`;
	const look = async (html, { later, timeoutMs = 5000 } = {}) => {
		const { window } = new JSDOM(html, { runScripts: "outside-only" });
		if (later) setTimeout(() => later(window.document), 150);
		const started = Date.now();
		const page = await window.eval(waitForInput(timeoutMs));
		return [page, Math.round((Date.now() - started) / 1000)];
	};
	assert.deepEqual(await look(box("")), ["signed-out", 0]);
	const editor = (document) => document.body.insertAdjacentHTML("beforeend", '<div class="ProseMirror"></div>');
	assert.deepEqual(await look(nav, { later: editor }), ["signed-in", 0]);
	// Before the page's scripts are there, a question would be lost.
	const scriptsReady = (document) => { document.querySelector("button").disabled = false; };
	assert.deepEqual(await look(box("disabled"), { timeoutMs: 100 }), ["", 0]);
	assert.deepEqual(await look(box("disabled"), { later: scriptsReady }), ["signed-out", 0]);
	assert.deepEqual(await look(box("disabled")), ["signed-out", 3]);
	assert.deepEqual(await look(nav, { timeoutMs: 100 }), ["", 0]);
});
