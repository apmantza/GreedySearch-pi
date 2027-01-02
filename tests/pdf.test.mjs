// src/search/pdf.mjs: what a source that is a PDF says.
import assert from "node:assert/strict";
import { test } from "node:test";
import { extractPdfMarkdown } from "../src/search/pdf.mjs";

/** A PDF with these lines on each page. */
function pdf(...pages) {
	const objects = ["<</Type/Catalog/Pages 2 0 R>>", "", "<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>"];
	const kids = pages.map((lines) => {
		const text = `BT /F 12 Tf 50 700 Td ${lines.map((line) => `(${line}) Tj 0 -20 Td`).join(" ")} ET`;
		const content = objects.push(`<</Length ${text.length}>>stream\n${text}\nendstream`);
		return `${objects.push(`<</Type/Page/Parent 2 0 R/MediaBox[0 0 600 800]/Contents ${content} 0 R/Resources<</Font<</F 3 0 R>>>>>>`)} 0 R`;
	});
	objects[1] = `<</Type/Pages/Kids[${kids.join(" ")}]/Count ${pages.length}>>`;
	let file = "%PDF-1.4\n";
	const starts = objects.map((object, i) => {
		const start = file.length;
		file += `${i + 1} 0 obj${object}endobj\n`;
		return `${String(start).padStart(10, "0")} 00000 n \n`;
	});
	const table = file.length;
	file += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${starts.join("")}trailer<</Root 1 0 R/Size ${objects.length + 1}>>\nstartxref\n${table}\n%%EOF`;
	return Buffer.from(file, "latin1");
}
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
