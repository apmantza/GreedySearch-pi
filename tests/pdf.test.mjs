// src/search/pdf.mjs: what a source that is a PDF says.
import assert from "node:assert/strict";
import { test } from "node:test";
import { extractPdfMarkdown } from "../src/search/pdf.mjs";
import { pdf } from "./helpers.mjs";

const read = (file) => extractPdfMarkdown(file, "https://a.test/papers/redis.pdf?v=2");

test("the text of all pages, line by line", async () => {
	const { title, pages, content, error } = await read(pdf(["Redis is fast", "It keeps data in memory"], ["Page two"]));
	assert.equal(error, undefined);
	assert.equal(title, "redis.pdf");
	assert.equal(pages, 2);
	assert.match(content, /^## PDF Content \(2 pages\)\n\nRedis is fast\nIt keeps data in memory\n[^]*Page two$/);
});

// Found when the PDF reader was replaced: the two numbers of a table's row became 62.569.
for (const [name, drawn, text] of [
	["columns without a space between them stay apart", "(62.5) Tj 60 0 Td (69) Tj", "62.5 69"],
	["so do columns that are drawn from right to left", "60 0 Td (62.5) Tj -60 0 Td (69) Tj", "62.5 69"],
	["a word with a small step back in it stays whole", "(Re) Tj 10 0 Td /F 11 Tf (dis) Tj", "Redis"],
])
	test(name, async () => assert.match((await read(pdf([`) Tj ${drawn} (`]))).content, new RegExp(`\n${text}$`)));

// A scan. The caller then tries the page in another way.
test("a PDF without text gives nothing", async () => assert.equal(await read(pdf([])), null));

test("a broken PDF is an error, and doesn't end the search", async () =>
	assert.match((await read(Buffer.from("%PDF-1.4 broken"))).error, /\w/));
