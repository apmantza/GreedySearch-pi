#!/usr/bin/env node
// Checks the Pi Roam plugin (roam/) as it ships: packs this package, installs Pi Roam beside it, then runs
// Pi Roam's own plugin check, the type-check and the plugin's tests. Needs Node 26.15.1 (Pi Roam's floor), npm,
// network, and Chrome (CHROMIUM_BIN, else google-chrome).
//
// With --live it also asks Google one question through the real CLI. That needs port 9222 free, so quit
// GreedySearch's Chrome first (node bin/launch.mjs --kill); CI leaves it out, as the sites are not ours.
//
// The package is unpacked OUTSIDE the folder Pi Roam is installed in, because Pi Roam refuses a plugin whose
// root contains the installation. Everything written stays in one temporary folder, home included.
import { execFileSync, spawn } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const PI_ROAM = "1.12.0";
const TESTING_DOM = "10.4.2";
const TYPESCRIPT = "7.0.2";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const [major, minor, patch] = process.versions.node.split(".").map(Number);
if (major < 26 || (major === 26 && (minor < 15 || (minor === 15 && patch < 1)))) {
	console.error(`Pi Roam needs Node 26.15.1 or newer; this is ${process.versions.node}.`);
	process.exit(1);
}
const live = process.argv.includes("--live");
// A run with a temporary folder of its own does not know the Chrome already there, and would kill it.
if (live && (await portTaken(9222))) {
	console.error("--live needs port 9222, and something is using it. If it is GreedySearch's Chrome: node bin/launch.mjs --kill");
	process.exit(1);
}

const temp = mkdtempSync(join(tmpdir(), "greedysearch-roam-"));
const app = join(temp, "app");
const plugin = join(temp, "plugin", "package");
const home = join(temp, "home");
for (const dir of [app, join(temp, "plugin"), home]) mkdirSync(dir, { recursive: true });
const env = {
	...process.env,
	HOME: home,
	TMPDIR: temp,
	CHROMIUM_BIN: process.env.CHROMIUM_BIN ?? "/usr/bin/google-chrome",
};

function portTaken(port) {
	return new Promise((done) => {
		const socket = connect({ host: "127.0.0.1", port });
		socket.once("connect", () => done(true)).once("error", () => done(false));
		socket.once("connect", () => socket.destroy());
	});
}

/** Runs a step to its end and prints its output in one piece, so that steps run side by side stay readable. */
function step(name, command, args, cwd) {
	return new Promise((done) => {
		const child = spawn(command, args, { cwd, env, stdio: ["ignore", "pipe", "pipe"], timeout: 180_000 });
		let output = "";
		for (const stream of [child.stdout, child.stderr]) stream.on("data", (chunk) => (output += chunk));
		child.on("error", (error) => done({ name, ok: false, output: `${output}\n${error}` }));
		child.on("close", (code, signal) => done({ name, ok: code === 0, output: signal ? `${output}\nended by ${signal}` : output }));
	});
}

try {
	const npmEnv = { ...process.env };
	execFileSync("npm", ["pack", "--ignore-scripts", "--pack-destination", temp], { cwd: root, env: npmEnv, stdio: "pipe" });
	const tarball = join(temp, readdirSync(temp).find((name) => name.endsWith(".tgz")));
	writeFileSync(join(app, "package.json"), JSON.stringify({ private: true, type: "module" }));
	execFileSync(
		"npm",
		[
			"install",
			"--ignore-scripts",
			"--no-audit",
			"--no-fund",
			tarball,
			`@earendil-works/pi-roam@${PI_ROAM}`,
			`@testing-library/dom@${TESTING_DOM}`,
			`typescript@${TYPESCRIPT}`,
		],
		{ cwd: app, env: npmEnv, stdio: "pipe" },
	);
	execFileSync("tar", ["-xzf", tarball, "-C", join(temp, "plugin")]);
	// The plugin's own name must resolve to the unpacked package, not to a second copy.
	rmSync(join(app, "node_modules", "@apmantza", "greedysearch-pi"), { recursive: true, force: true });
	symlinkSync(join(app, "node_modules"), join(plugin, "node_modules"));
	cpSync(join(root, "roam", "test"), join(plugin, "roam", "test"), { recursive: true });

	const roam = join(app, "node_modules", "@earendil-works", "pi-roam");
	const bin = JSON.parse(readFileSync(join(roam, "package.json"), "utf8")).bin;
	const cli = join(roam, typeof bin === "string" ? bin : bin["pi-roam"]);
	const node = process.execPath;
	// search.test.ts runs against a stand-in for the search CLI, so it gets a copy of the package to itself.
	const stubbed = join(temp, "stubbed", "package");
	cpSync(plugin, stubbed, { recursive: true, verbatimSymlinks: true });
	cpSync(join(stubbed, "roam", "test", "stub-search.mjs"), join(stubbed, "bin", "search.mjs"));
	const test = (file, cwd = plugin) =>
		step(
			file,
			node,
			[
				"--import",
				"@earendil-works/pi-roam/v1/testing/register",
				"--test",
				"--test-force-exit",
				`roam/test/${file}`,
			],
			cwd,
		);
	const results = await Promise.all([
		step("pi-roam plugin check", node, [cli, "plugin", "check", "."], plugin),
		step("type-check", node, [join(app, "node_modules", "typescript", "bin", "tsc"), "-p", "roam", "--noEmit"], plugin),
		test("server.test.ts"),
		test("worker.test.ts"),
		test("web.test.tsx"),
		test("search.test.ts", stubbed),
	]);
	if (live) {
		results.push(await test("live.test.ts"));
		results.push(await step("close the live run's Chrome", node, [join(plugin, "bin", "launch.mjs"), "--kill"], plugin));
	}
	for (const { name, ok, output } of results) console.log(`\n=== ${ok ? "ok" : "FAILED"}: ${name}\n${output.trim()}`);
	process.exitCode = results.every(({ ok }) => ok) ? 0 : 1;
} finally {
	rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
