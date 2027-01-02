// Reading Gemini's page, in both of the layouts Google serves.
//
// Recurrence: on 2027-01-01 a redesign reached some page loads, and every research run and combined answer that met it
// failed with "Element not found: rich-textarea .ql-editor".
import assert from "node:assert/strict";
import { test } from "node:test";
import { JSDOM } from "jsdom";
import { bestAnswer, FIND_COPY_BUTTON, IS_WRITING, READ_ANSWER } from "../extractors/gemini-page.mjs";
import { SELECTORS } from "../extractors/selectors.mjs";

const icon = (name) => `<mat-icon data-mat-icon-name="${name}"></mat-icon>`;
const span = (name) => `<span aria-hidden="true">${name}</span>`;
const answer =
	'<p>Paris, see <a href="https://a.example/x">A  site</a></p>';
const layouts = {
	old: {
		input: '<rich-textarea><div class="ql-editor"></div></rich-textarea>',
		question: `<user-query-content>Q<button id="q">${icon("copy")}</button></user-query-content>`,
		empty: "<model-response></model-response>",
		writing:
			'<model-response>Gemini said<message-content><div aria-busy="true">Par</div></message-content></model-response>',
		done: `<model-response>Gemini said<message-content><div aria-busy="false">${answer}</div><code-block><button id="code">${icon("copy")}</button></code-block></message-content><button id="answer">${icon("copy")}</button></model-response>`,
		stop: "",
	},
	new: {
		input: '<div data-test-id="prompt-input" contenteditable="true"></div>',
		question: `<div data-test-id="user-query">Q<button id="q">${span("content_copy")}</button></div>`,
		empty: '<section data-test-id="model-response"></section>',
		writing:
			'<section data-test-id="model-response"><div><p>Par</p></div></section>',
		done: `<section data-test-id="model-response"><div>${answer}<div><button id="code">${span("content_copy")}</button><pre></pre></div></div><div role="toolbar"><button id="answer">${span("content_copy")}</button><button>${span("more_horiz")}</button></div></section>`,
		stop: '<button data-test-id="stop-button"></button>',
	},
};

function look(...parts) {
	const { window } = new JSDOM(parts.join(""), { runScripts: "outside-only" });
	return {
		has: (selector) => !!window.document.querySelector(selector),
		text: window.eval(`${READ_ANSWER}.text`),
		links: JSON.parse(window.eval(`JSON.stringify(${READ_ANSWER}.links)`)),
		writing: window.eval(IS_WRITING),
		copies: window.eval(`${FIND_COPY_BUTTON}?.id`),
	};
}

for (const [name, page] of Object.entries(layouts)) {
	const before = look(page.input);
	const empty = look(page.question, page.empty, page.stop);
	const writing = look(page.question, page.writing, page.stop);
	const done = look(page.question, page.done);

	test(`Gemini, ${name} layout: finds the input box`, () => {
		assert.ok(before.has(SELECTORS.gemini.input));
		assert.equal(before.text, "");
	});
	test(`Gemini, ${name} layout: knows when the answer is still being written`, () => {
		assert.equal(empty.text, "");
		assert.equal(writing.text, "Par");
		assert.ok(writing.writing);
	});
	test(`Gemini, ${name} layout: reads the finished answer only`, () => {
		assert.match(done.text, /^Paris, see/);
		assert.doesNotMatch(done.text, /more_horiz|Gemini said/);
		assert.ok(!done.writing);
	});
	test(`Gemini, ${name} layout: keeps the answer's links`, () => {
		assert.equal(done.links[0].url, "https://a.example/x");
		assert.equal(done.links[0].title, "A site");
	});
	test(`Gemini, ${name} layout: copies the answer, not the question or a code block`, () => {
		assert.equal(writing.copies, undefined);
		assert.equal(done.copies, "answer");
	});
}

// Recurrence: Gemini's sources are buttons, so every signed-out answer came back without any.
test("Gemini: finds the page behind each source button", () => {
	// As Gemini sent it on 2027-01-02, shortened.
	const chip = (title, data) =>
		`<source-inline-chip><button jslog="262206;track:generic_click;BardVeMetadataKey:${data}"><div><span class="source-title">${title}</span><span class="source-count">+ 1</span></div></button></source-inline-chip>`;
	const about = (url) => btoa(JSON.stringify([["r_da8b", null, "en"], null, [url], null, [0], [url]]));
	const { links } = look(
		`<model-response>Gemini said<message-content>${answer}${chip("HeroDevs", about("https://b.example/eol#:~:text=js%2026"))}${chip("Broken", "@@")}${chip("Other", btoa('["en"]'))}<button jslog="1;track:x">Copy</button></message-content></model-response>`,
	);
	assert.deepEqual(links, [
		{ title: "A site", url: "https://a.example/x" },
		{ title: "HeroDevs", url: "https://b.example/eol#:~:text=js%2026" },
	]);
});

// Recurrence: a copy shorter than the question counted as the question itself. The prompts of research and synthesis are
// long, so their answers were always read from the page, which had turned `\\"` into `"`, and the JSON was broken.
const LONG = `Write JSON. ${"Here is a source. ".repeat(50)}`;
const COPIED = '```json\n{"answer": "Write \\\\\\" in JSON"}\n```';
for (const [name, copied, onPage, question, best] of [
	["the copy, however long the question", COPIED, "JSON\nTree\nanswer\n:\nWrite \" in JSON", LONG, COPIED],
	["the page when nothing was copied", "", "Paris", "Q", "Paris"],
	["the page when the question was copied", "What is\n it?", "Paris", "what is it?", "Paris"],
	["the page when one line of the answer was copied", "Paris", "Paris is the capital.", "Q", "Paris is the capital."],
	["the copy when the page can't be read", " Paris ", "", "Q", "Paris"],
])
	test(`Gemini's answer: ${name}`, () => assert.equal(bestAnswer(copied, onPage, question), best));
