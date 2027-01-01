// The Greedy Search settings on the page.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { type ComponentPage, componentPage } from "@earendil-works/pi-roam/v1/testing/component";
import { ThingPart } from "@earendil-works/pi-roam/v1/web";
import { waitFor } from "@testing-library/dom";
import { SearchKind } from "../contract.ts";

const calls = (page: ComponentPage, method: string) =>
	page.calls.log.filter((call) => call.method === method).map(({ args }) => args[0]);

async function open(as: "editor" | "viewer") {
	const page = await componentPage({ as });
	const thing = await page.make(SearchKind, { name: "Search", input: { disabled: [] } });
	page.render(<ThingPart part="Settings" readOnly={false} thing={thing} workspace={page.team} />);
	return page;
}

describe("the greedy search settings", () => {
	it("shows the toggle and lets an editor change options", async () => {
		const page = await open("editor");
		const visible = await page.screen.findByRole("switch", { name: /Visible Chrome/ });
		assert.equal(visible.getAttribute("aria-checked"), "false");
		await page.user.click(visible);
		await waitFor(() => assert.equal(visible.getAttribute("aria-checked"), "true"));
		await page.loaded();
		assert.deepEqual(calls(page, "configure"), [{ visible: true }]);
	});

	it("shows a viewer the state read-only", async () => {
		const page = await open("viewer");
		const switches = await page.screen.findAllByRole("switch");
		assert.equal(switches.length, 3);
		for (const one of switches) {
			assert.ok(one.matches(":disabled, [aria-disabled=true]"), one.outerHTML);
		}
	});
});
