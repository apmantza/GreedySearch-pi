// Reading the answer of Google's AI Mode.
import assert from "node:assert/strict";
import { test } from "node:test";
import { JSDOM } from "jsdom";
import { READ_ANSWER } from "../extractors/google-page.mjs";

const read = (html) => {
	const url = "https://www.google.com/search?udm=50";
	const { window } = new JSDOM(html, { runScripts: "outside-only", url });
	return JSON.parse(window.eval(READ_ANSWER));
};

// Recurrence: on 2027-01-02 "[Highlight start]" and "[Highlight end]", which Google hides from sight for screen readers,
// stood in the answer around every marked passage.
test("Google: notes for screen readers are not part of the answer", () => {
	const note = (text) => `<span data-skip-highlighting="">${text}</span>`;
	const marked = `<mark>${note(" [Highlight start] ")}checks delivery${note(" [Highlight end] ")}</mark>`;
	assert.equal(read(`<div class="pWvJNd"><p>TCP ${marked}. <b data-skip-highlighting="">Use it.</b></p></div>`).answer, "TCP checks delivery. Use it.");
});

test("Google: a source has its heading, and Google's own links are none", () => {
	const { sources } = read(`<div class="pWvJNd">A</div>
		<div data-snhf><h3>TCP explained</h3><a href="https://a.example/tcp#top">x</a></div>
		<div data-snhf><h3>Help</h3><a href="https://support.google.com/">x</a></div>
		<div data-snhf><h3>UDP explained</h3><a href="/goto?url=token">x</a></div>`);
	assert.deepEqual(sources, [
		{ url: "https://a.example/tcp", title: "TCP explained", needsRedirect: false },
		{ url: "https://www.google.com/goto?url=token", title: "UDP explained", needsRedirect: true },
	]);
});

test("Google: no answer on the page", () => assert.deepEqual(read("<p>Hi</p>"), { answer: "", sources: [] }));
