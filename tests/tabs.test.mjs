// The program that holds a tab's connection (bin/cdp.mjs), with a stand-in for Chrome.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdirSync, writeFileSync } from "node:fs";
import http from "node:http";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { test } from "node:test";
import { tempDir } from "./helpers.mjs";

const TAB = "ABCDEF0123456789";
const results = {
	"Target.getTargets": { targetInfos: [{ targetId: TAB, type: "page", title: "T", url: "https://example.com/" }] },
	"Target.attachToTarget": { sessionId: "s1" },
};

/** Chrome's debugging port: answers each call, and notes them. */
async function chrome() {
	const calls = [];
	const sockets = [];
	const server = http.createServer().on("upgrade", (req, socket) => {
		const accept = createHash("sha1").update(`${req.headers["sec-websocket-key"]}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest("base64");
		socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
		socket.on("error", () => {});
		sockets.push(socket);
		socket.on("data", (data) => {
			// Every message from a client is masked; those here are under 64 KB.
			for (let at = 0; at + 6 <= data.length; ) {
				let length = data[at + 1] & 127;
				let start = at + 2;
				if (length === 126) [length, start] = [data.readUInt16BE(at + 2), at + 4];
				const text = data.subarray(start + 4, start + 4 + length).map((byte, i) => byte ^ data[start + (i % 4)]);
				const isText = (data[at] & 15) === 1;
				at = start + 4 + length;
				if (!isText) continue;
				const call = JSON.parse(Buffer.from(text).toString());
				calls.push(call);
				const reply = Buffer.from(JSON.stringify({ id: call.id, sessionId: call.sessionId, result: results[call.method] ?? {} }));
				const size = reply.length < 126 ? [reply.length] : [126, reply.length >> 8, reply.length & 255];
				socket.write(Buffer.concat([Buffer.from([129, ...size]), reply]));
			}
		});
	});
	await once(server.listen(0, "127.0.0.1"), "listening");
	const quit = () => {
		for (const socket of sockets) socket.destroy();
		server.close();
	};
	return { calls, quit, port: server.address().port };
}

// Recurrence (#74): Chrome draws only the tab in front, and Gemini stopped after 80 characters in any other. ChatGPT and
// Gemini each kept putting their own tab in front, and took it from one another.
test("a tab behaves as the one in front, before anything is done in it", async (t) => {
	const { calls, quit, port } = await chrome();
	const dir = tempDir();
	const profile = join(dir, "profile");
	mkdirSync(profile);
	writeFileSync(join(profile, "DevToolsActivePort"), `${port}\n/devtools/browser/x`);
	const cdp = async (...args) => {
		const child = spawn(process.execPath, [fileURLToPath(new URL("../bin/cdp.mjs", import.meta.url)), ...args], {
			env: { ...process.env, CDP_PROFILE_DIR: profile, TMPDIR: dir, TEMP: dir, TMP: dir },
		});
		let said = "";
		for (const stream of [child.stdout, child.stderr]) stream.on("data", (chunk) => (said += chunk));
		await once(child, "close");
		return said.trim();
	};
	// The program ends with Chrome.
	t.after(quit);
	await cdp("list");
	assert.equal(await cdp("evalraw", TAB, "Page.reload"), "{}");
	const inTab = calls.filter((call) => call.sessionId === "s1");
	assert.deepEqual(
		inTab.map(({ method, params }) => [method, params]),
		[["Emulation.setFocusEmulationEnabled", { enabled: true }], ["Page.reload", {}]],
	);
});
