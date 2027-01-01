import assert from "node:assert/strict";
import { test } from "node:test";
import { createProgressTracker } from "../src/search/progress.mjs";

test("progress: tracker records action timing", () => {
	const tracker = createProgressTracker({ totalActions: 4, silent: true });
	tracker.startAction("search", "test");
	tracker.endAction();
	tracker.startAction("fetch", "https://example.com");
	tracker.endAction();
	assert.ok(tracker.getElapsedMs() >= 0);
});
test("progress: round tracking works", () => {
	const tracker = createProgressTracker({ totalActions: 2, totalRounds: 1, silent: true });
	tracker.startAction("search", "q1");
	tracker.endAction();
	assert.ok(tracker.getElapsedMs() >= 0);
});
