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
