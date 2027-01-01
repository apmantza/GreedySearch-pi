// One real search: the real CLI, Chrome and Google. Run by `npm run test:pi-roam -- --live`, not in CI.

import assert from "node:assert/strict";
import { after, before, it } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import type { TestHarness, TestServer } from "@earendil-works/pi-roam/v1/testing";
import { server, session, value } from "./session.ts";

let t: TestServer;
let h: TestHarness;

before(async () => {
	t = await server();
	({ h } = await session(t));
});

after(async () => {
	await h?.close(context);
	await t?.close(context);
});

it("answers a question through Google", { timeout: 150_000 }, async () => {
	const got = await value(
		h,
		'return await tools.greedysearch__tools__search({ query: "What is the capital of France?", engine: "google" });',
	);
	assert.match(got.answer, /Paris/);
});
