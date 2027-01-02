// src/search/pdf.mjs — The text of a PDF

/**
 * A page's text. The library puts a space into a gap, but not where the text goes on further left, as it can between
 * the columns of a table: there, 62.5 and 69 would become 62.569. An accent is a smaller step back, within a word.
 */
function pageText(items) {
	let text = "";
	let endsAt = 0;
	for (const { str, transform, width, height, hasEOL } of items) {
		const x = transform[4];
		if (str.trim()) {
			if (endsAt - x > height && text && !/\s$/.test(text)) text += " ";
			endsAt = x + width;
		}
		text += str;
		if (hasEOL) text += "\n";
	}
	return text;
}

export async function extractPdfMarkdown(buffer, url) {
	try {
		// Loaded on first use: most searches meet no PDF.
		const { getDocumentProxy } = await import("unpdf");
		const pdf = await getDocumentProxy(new Uint8Array(buffer));
		try {
			const pages = [];
			for (let number = 1; number <= pdf.numPages; number++) {
				const page = await pdf.getPage(number);
				pages.push(pageText((await page.getTextContent()).items));
			}
			const text = pages.join("\n").trim();
			if (!text) return null;
			return {
				title: new URL(url).pathname.split("/").pop() || "Document.pdf",
				content: `## PDF Content (${pdf.numPages} pages)\n\n${text}`,
				pages: pdf.numPages,
			};
		} finally {
			await pdf.loadingTask.destroy();
		}
	} catch (error) {
		return { error: error.message || String(error) };
	}
}
