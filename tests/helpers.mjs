import { cpSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

/** An empty folder, removed when the test file ends. Inside the project, so that copied code finds node_modules. */
export function tempDir() {
	mkdirSync(join(ROOT, "results"), { recursive: true });
	const dir = mkdtempSync(join(ROOT, "results", "test-"));
	process.once("exit", () =>
		rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }),
	);
	return dir;
}

/** A copy of the project's folders with an empty bin/, for tests that put stand-ins in some files' places. */
export function projectCopy(...folders) {
	const root = tempDir();
	for (const folder of folders)
		cpSync(join(ROOT, folder), join(root, folder), { recursive: true });
	mkdirSync(join(root, "bin"));
	return {
		path: (...parts) => join(root, ...parts),
		load: (...parts) => import(pathToFileURL(join(root, ...parts))),
	};
}

export function alive(pid) {
	try {
		return process.kill(pid, 0);
	} catch {
		return false;
	}
}

/** Waits up to 5s for processes that were told to end. */
export async function ended(...pids) {
	const deadline = Date.now() + 5000;
	while (pids.some(alive) && Date.now() < deadline)
		await new Promise((resolve) => setTimeout(resolve, 50));
}

/** A PDF with these lines on each page. */
export function pdf(...pages) {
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
