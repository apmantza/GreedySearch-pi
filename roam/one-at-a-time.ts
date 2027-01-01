// GreedySearch has one Chrome per machine, and searches that share it break each other. Each session has a worker of
// its own, so the turn is a lock on a file beside that Chrome's profile. It is SQLite's lock because the system frees
// it when its holder dies: a lock file with a pid in it would need rules for stale ones.

import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as pause } from "node:timers/promises";

const SQLITE_BUSY = 5;
const POLL_MS = 200;

/** The lock, or `undefined` while another search holds it. */
function tryLock(): DatabaseSync | undefined {
	const lock = new DatabaseSync(join(tmpdir(), "greedysearch-roam-search.lock"), { timeout: 0 });
	try {
		lock.exec("BEGIN EXCLUSIVE");
		return lock;
	} catch (error) {
		lock.close();
		if ((error as { errcode?: number }).errcode === SQLITE_BUSY) return undefined;
		throw error;
	}
}

/** Runs `work` once no other session's search runs. An abort ends the wait, and then `work` never starts. */
export async function oneAtATime<T>(work: () => Promise<T>, signal: AbortSignal | undefined): Promise<T> {
	signal?.throwIfAborted();
	let lock = tryLock();
	while (lock === undefined) {
		await pause(POLL_MS, undefined, { signal });
		lock = tryLock();
	}
	try {
		return await work();
	} finally {
		lock.close();
	}
}
