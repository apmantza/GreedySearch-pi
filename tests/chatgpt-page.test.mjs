// Waiting for the answer on ChatGPT's signed-out page.
import assert from "node:assert/strict";
import { test } from "node:test";
import { JSDOM } from "jsdom";
import { waitForAnonymousAnswer } from "../extractors/chatgpt-page.mjs";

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
