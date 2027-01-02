// Starting and stopping GreedySearch's own Chrome: the real commands, on a port and temp folder of their own, with a
// stand-in for Chrome.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, beforeEach, describe, test } from "node:test";
import { alive, ended, projectCopy } from "./helpers.mjs";

const PORT = 9229;

// Answers as Chrome does on its debugging port, and ends when told Browser.close, leaving a note that it was asked.
const CHROME = `
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import http from "node:http";
const port = ${PORT};
http
	.createServer((req, res) =>
		res.end(JSON.stringify(req.url === "/json/version" ? { webSocketDebuggerUrl: \`ws://localhost:\${port}/devtools/browser/x\` } : [])),
	)
	.on("upgrade", (req, socket) => {
		const accept = createHash("sha1").update(req.headers["sec-websocket-key"] + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64");
		socket.write(\`HTTP/1.1 101 Switching Protocols\\r\\nUpgrade: websocket\\r\\nConnection: Upgrade\\r\\nSec-WebSocket-Accept: \${accept}\\r\\n\\r\\n\`);
		socket.on("error", () => {});
		socket.on("data", (frame) => {
			const text = Buffer.from(frame.subarray(6).map((byte, i) => byte ^ frame[2 + (i % 4)])).toString();
			if (!text.includes("Browser.close") || process.env.IGNORES_CLOSE) return;
			writeFileSync(process.env.CLOSED_PROPERLY, "");
			process.exit();
		});
	})
	.listen(port);
`;

describe("the Chrome commands", { skip: process.platform === "win32" }, () => {
	const copy = projectCopy("src", "extractors");
	const constants = copy.path("src", "search", "constants.mjs");
	const edit = (file, from, to) => {
		const code = readFileSync(file, "utf8");
		assert.ok(code.includes(from), `${file} has no "${from}"`);
		writeFileSync(file, code.replace(from, to));
	};
	edit(constants, "GREEDY_PORT = 9222", `GREEDY_PORT = ${PORT}`);
	for (const name of ["launch", "launch-visible", "visible", "kill-visible", "gschrome"])
		copyFileSync(new URL(`../bin/${name}.mjs`, import.meta.url), copy.path("bin", `${name}.mjs`));

	// A Chrome that is asked for its version says so and ends.
	const script = (name, line) => {
		writeFileSync(copy.path(name), `#!/bin/sh\n[ "$1" = --version ] && echo "Google Chrome 150.0.1.2" && exit\n${line}\n`, { mode: 0o755 });
		return copy.path(name);
	};
	writeFileSync(copy.path("chrome.mjs"), CHROME);
	// The flags follow, as on Chrome's own command line.
	const chrome = script("chrome", `exec "${process.execPath}" "${copy.path("chrome.mjs")}" "$@"`);
	const deaf = script("deaf", `IGNORES_CLOSE=1 exec "${process.execPath}" "${copy.path("chrome.mjs")}" "$@"`);
	const stuck = script("stuck", "exec sleep 60 # $@");
	const closed = copy.path("closed-properly");
	const pidFile = copy.path("greedysearch-chrome.pid");
	const chromes = new Set();

	const run = (command, { as = chrome, visible, node = "", tmp = copy.path(), home = copy.path("home"), env = {} } = {}) => {
		const [name, ...args] = command.split(" ");
		const { status, stdout, stderr } = spawnSync(process.execPath, [copy.path("bin", `${name}.mjs`), ...args], {
			encoding: "utf8",
			timeout: 30_000,
			env: {
				...process.env,
				CHROME_PATH: as,
				CLOSED_PROPERLY: closed,
				TMPDIR: tmp,
				HOME: home,
				GREEDY_SEARCH_PROFILE_DIR: "",
				GREEDY_SEARCH_VISIBLE: visible ? "1" : "",
				NODE_OPTIONS: node,
				...env,
			},
		});
		const pid = existsSync(pidFile) ? Number(readFileSync(pidFile, "utf8")) : 0;
		if (pid) chromes.add(pid);
		return { status, pid, said: stdout + stderr };
	};
	// The system's tools for finding processes say nothing.
	const without = (name) =>
		`--import=data:text/javascript,${encodeURIComponent(`import c from"node:child_process";import{syncBuiltinESMExports as s}from"node:module";c.${name}=()=>"";s()`)}`;
	const headless = (pid) =>
		spawnSync("ps", ["-p", String(pid), "-o", "args="], { encoding: "utf8" }).stdout.includes("--headless");
	after(() => {
		for (const pid of chromes) if (alive(pid)) process.kill(pid, "SIGKILL");
	});
	const reset = () => {
		for (const pid of chromes) if (alive(pid)) process.kill(pid, "SIGKILL");
		rmSync(closed, { force: true });
		rmSync(pidFile, { force: true });
		return ended(...chromes);
	};

	for (const [command, visible] of [
		["launch --headless", false],
		["launch", false],
		["gschrome launch-headless", false],
		["visible", true],
		["launch-visible", true],
		["gschrome launch-visible", true],
	])
		test(`${command}: starts Chrome ${visible ? "with" : "without"} a window, in place of one of the other kind`, async () => {
			await reset();
			const other = run(visible ? "launch --headless" : "visible");
			assert.ok(alive(other.pid), other.said);
			const { status, pid, said } = run(command);
			assert.equal(status, 0, said);
			assert.ok(alive(pid), said);
			assert.notEqual(pid, other.pid, said);
			assert.ok(!alive(other.pid), "the other one still runs");
			assert.equal(headless(pid), !visible);
			assert.equal(run(command).pid, pid, "a second call does not start it again");
		});

	// Recurrence: all of these but launch.mjs ended Chrome with SIGKILL, before it wrote the cookies of a sign-in to disk. And on
	// Linux and macOS visible.mjs and kill-visible.mjs found Chrome by its pid file only, and without one said that
	// they had stopped it.
	for (const command of ["launch --kill", "visible --kill", "launch-visible --kill", "kill-visible", "gschrome kill"])
		test(`${command}: closes Chrome properly, also without its pid file`, async () => {
			await reset();
			const { pid, said } = run("launch --headless");
			assert.ok(alive(pid), said);
			rmSync(pidFile);
			const { status } = run(command);
			await ended(pid);
			assert.equal(status, 0);
			assert.ok(!alive(pid), "it still runs");
			assert.ok(existsSync(closed), "it was killed without being asked to close");
		});

	test("launch --kill: ends a Chrome that does not close when asked", async () => {
		await reset();
		const { pid, said } = run("launch --headless", { as: deaf });
		assert.ok(alive(pid), said);
		assert.equal(run("launch --kill").status, 0);
		assert.ok(!alive(pid), "it still runs");
	});

	// Recurrence: launch.mjs said "Stopped Chrome" as soon as it had sent the signal, whether or not Chrome ended.
	test("launch --kill: says so when it cannot stop Chrome", async () => {
		await reset();
		const { pid } = run("launch --headless", { as: deaf });
		const powerless = "const{kill}=process;process.kill=(id,signal)=>signal?true:kill.call(process,id,0)";
		const { status, said } = run("launch --kill", { node: `--import=data:text/javascript,${powerless}` });
		assert.ok(alive(pid));
		assert.match(said, /Could not stop Chrome/);
		assert.equal(status, 1);
	});

	test("launch: GREEDY_SEARCH_VISIBLE=1 starts it with a window, unless --headless is given", async () => {
		await reset();
		assert.ok(!headless(run("launch", { visible: true }).pid));
		assert.ok(headless(run("launch --headless", { visible: true }).pid));
	});

	for (const command of ["launch --status", "visible --status", "launch-visible --status", "gschrome status"])
		test(`${command}: knows whether Chrome runs`, async () => {
			await reset();
			assert.match(run(command).said, /not running/i);
			const { pid } = run("launch --headless");
			assert.match(run(command).said, new RegExp(`\\b${pid}\\b`));
		});

	// What a search does to have Chrome run.
	writeFileSync(
		copy.path("bin", "search.mjs"),
		`import { ensureChrome } from "../src/search/chrome.mjs";\nawait ensureChrome().catch((error) => { console.log(error.message); process.exitCode = 1; });`,
	);

	// Recurrence (2027-01-02): every search ended the program it found on the port with SIGKILL, and launch.mjs did too.
	// That may be somebody's own browser.
	describe("with another program on the port", () => {
		let other;
		before(async () => {
			await reset();
			const server = `require("http").createServer((q, r) => r.end("{}")).listen(${PORT}, () => console.log("up"))`;
			other = spawn(process.execPath, ["-e", server], { stdio: ["ignore", "pipe", "inherit"] });
			await once(other.stdout, "data");
		});
		after(() => other.kill());
		for (const command of ["launch --headless", "visible", "launch --kill", "launch --status", "search"])
			test(`${command}: leaves it alone and says so`, async () => {
				const { status, said } = run(command);
				await new Promise((resolve) => setTimeout(resolve, 100));
				assert.ok(alive(other.pid) && other.signalCode === null, "it was ended");
				assert.equal(status, 1, said);
				assert.match(said, new RegExp(`^Another program uses port ${PORT} \\(pid ${other.pid}\\).*\\n$`));
			});
		test("also when the system does not say which program it is", () => {
			const { status, said } = run("launch --headless", { node: without("execSync") });
			assert.equal(status, 1);
			assert.match(said, /^Another program uses port \d+, which/);
		});
	});

	test("launch --kill: stops the Chrome that it started, also when its command line cannot be read", async () => {
		await reset();
		const { pid } = run("launch --headless");
		const { said } = run("launch --kill", { node: without("execFileSync") });
		await ended(pid);
		assert.ok(!alive(pid), said);
	});

	test("launch --kill: stops a Chrome that has not opened its port yet", async () => {
		await reset();
		const early = spawn(script("early", `exec "${process.execPath}" -e "setTimeout(() => {}, 60000)" -- "$@"`), [
			`--remote-debugging-port=${PORT}`,
			`--user-data-dir=${copy.path("greedysearch-chrome-profile")}`,
		]);
		await once(early, "spawn");
		writeFileSync(pidFile, String(early.pid));
		const over = once(early, "exit");
		try {
			assert.match(run("launch --kill").said, new RegExp(`Stopped Chrome \\(pid ${early.pid}\\)`));
		} finally {
			early.kill("SIGKILL");
		}
		assert.equal((await over)[1], "SIGKILL");
	});

	test("a Chrome of ours that was started with another temp folder is used, and can be stopped", async () => {
		await reset();
		const { pid } = run("launch --headless");
		const tmp = copy.path("elsewhere");
		mkdirSync(tmp);
		assert.match(run("launch --headless", { tmp }).said, new RegExp(`already running \\(pid ${pid}\\)`));
		assert.match(run("launch --kill", { tmp }).said, new RegExp(`Stopped Chrome \\(pid ${pid}\\)`));
	});

	const profileOf = (pid) =>
		spawnSync("ps", ["-ww", "-p", String(pid), "-o", "args="], { encoding: "utf8" }).stdout.match(/--user-data-dir=(.*?) --/)?.[1];

	// Recurrence: the profile was in the temporary folder, and its sign-ins went with it at a restart.
	describe("the profile of version 3.0.0, in the temporary folder", () => {
		const old = copy.path("greedysearch-chrome-profile");
		const has = (...parts) => existsSync(join(...parts));
		const make = (...dirs) => {
			for (const dir of dirs) {
				mkdirSync(join(dir, "Default", "Cache"), { recursive: true });
				writeFileSync(join(dir, "Default", "Cookies"), `of ${dir}`);
				symlinkSync("host-1", join(dir, "SingletonLock"));
			}
		};
		const cookies = (profile) => readFileSync(join(profile, "Default", "Cookies"), "utf8");
		beforeEach(async () => {
			await reset();
			rmSync(old, { recursive: true, force: true });
		});

		test("moves to the home folder, without its cache and locks", () => {
			make(old);
			const home = copy.path("moved");
			const { pid, said } = run("launch --headless", { home });
			const profile = profileOf(pid);
			assert.ok(profile?.startsWith(home), said);
			assert.equal(cookies(profile), `of ${old}`);
			assert.ok(!has(profile, "Default", "Cache") && !has(old));
			assert.throws(() => lstatSync(join(profile, "SingletonLock")));
		});

		test("does not replace one that is there", () => {
			const home = copy.path("kept");
			const profile = profileOf(run("launch --headless", { home }).pid);
			make(old, profile);
			run("launch --kill", { home });
			const { status, said } = run("launch --headless", { home });
			assert.equal(status, 0, said);
			assert.equal(cookies(profile), `of ${profile}`);
			assert.ok(has(old));
		});

		// On a machine that others use too, anybody can put a folder in /tmp.
		test("is not taken over when it is somebody else's", () => {
			make(old);
			const node = "--import=data:text/javascript,const{getuid}=process;process.getuid=()=>getuid()+1";
			const { pid, said } = run("launch --headless", { home: copy.path("other"), node });
			assert.ok(alive(pid), said);
			assert.ok(!has(profileOf(pid), "Default") && has(old));
		});

		test("is stopped first when its Chrome still runs", async () => {
			make(old);
			const before = spawn(chrome, [`--remote-debugging-port=${PORT}`, `--user-data-dir=${old}`, "--headless=new", "about:blank"], {
				env: { ...process.env, CLOSED_PROPERLY: closed },
			});
			chromes.add(before.pid);
			while (!(await fetch(`http://localhost:${PORT}/json/version`).catch(() => null))) await new Promise((r) => setTimeout(r, 50));
			// Not run(): it blocks this process, which has to take note that its child ended.
			const launcher = spawn(process.execPath, [copy.path("bin", "launch.mjs"), "--headless"], {
				env: { ...process.env, CHROME_PATH: chrome, CLOSED_PROPERLY: closed, TMPDIR: copy.path(), HOME: copy.path("upgraded"), GREEDY_SEARCH_PROFILE_DIR: "" },
			});
			await once(launcher, "exit");
			const pid = Number(readFileSync(pidFile, "utf8"));
			chromes.add(pid);
			assert.ok(has(closed), "it was not asked to close");
			assert.ok(!alive(before.pid), "it still runs");
			assert.equal(cookies(profileOf(pid)), `of ${old}`);
		});

		test("stays whole when it can't be moved, and is moved the next time", () => {
			make(old);
			const home = copy.path("full");
			const node = `--import=data:text/javascript,${encodeURIComponent('import f from"node:fs";import{syncBuiltinESMExports as s}from"node:module";f.cpSync=()=>{throw new Error("disk full")};s()')}`;
			const { status, said } = run("launch --headless", { home, node });
			assert.equal(status, 1);
			assert.match(said, /Could not move the Chrome profile.*disk full/);
			assert.equal(cookies(old), `of ${old}`);
			assert.equal(cookies(profileOf(run("launch --headless", { home }).pid)), `of ${old}`);
		});
	});

	test("GREEDY_SEARCH_PROFILE_DIR says where the profile's folder is", async () => {
		await reset();
		const { pid } = run("launch --headless", { env: { GREEDY_SEARCH_PROFILE_DIR: copy.path("set") } });
		assert.equal(profileOf(pid), copy.path("set", "greedysearch-chrome-profile"));
		assert.equal(statSync(profileOf(pid)).mode & 0o777, 0o700, "others can read the sign-ins");
	});
	test("a folder for it that can't be made is an error that says what to do", async () => {
		await reset();
		writeFileSync(copy.path("a-file"), "");
		const { status, said } = run("launch --headless", { env: { GREEDY_SEARCH_PROFILE_DIR: copy.path("a-file") } });
		assert.equal(status, 1);
		assert.match(said, /Set GREEDY_SEARCH_PROFILE_DIR to a folder that can be written to/);
	});

	// Recurrence: 0 is documented as "never", and counted as not set.
	for (const [limit, restarts] of [["", true], ["0", false], ["30", false]])
		test(`search: idle for 10 minutes with a limit of "${limit}": ${restarts ? "a new" : "the same"} Chrome`, async () => {
			await reset();
			const { pid } = run("launch --headless");
			writeFileSync(copy.path("greedysearch-chrome-last-activity"), String(Date.now() - 600_000));
			assert.equal(run("search", { env: { GREEDY_SEARCH_IDLE_TIMEOUT_MINUTES: limit } }).pid !== pid, restarts);
		});

	test("search: the time that an earlier Chrome was idle does not count for a new one", async () => {
		await reset();
		run("launch --headless");
		writeFileSync(copy.path("greedysearch-chrome-last-activity"), String(Date.now() - 600_000));
		run("launch --kill");
		const { pid } = run("launch --headless");
		assert.equal(run("search").pid, pid);
	});

	test("search: changes a Chrome of the other kind, but not within a research run", async () => {
		await reset();
		const { pid } = run("visible");
		assert.equal(run("search", { env: { GREEDY_SEARCH_RESEARCH_CHILD: "1" } }).pid, pid);
		assert.ok(headless(run("search").pid));
	});

	// Recurrence (2027-01-02): Chrome said "Socket path too long" and ended. We waited 15 seconds for it, and said only
	// that it did not become ready.
	for (const [name, lines, reason] of [
		["a fatal error, before its stack", ["[1:1:0102/135527.8:ERROR:dbus/bus.cc:408] no bus", "[1:1:0102/135527.8:FATAL:a/b.cc:315] Socket path too long", "#0 0x55"], "Socket path too long"],
		["its last words", ["first", "chrome: libnss3.so: cannot open shared object file"], "chrome: libnss3.so: cannot open shared object file"],
	])
		test(`a Chrome that ends at once: says why, with ${name}`, async () => {
			await reset();
			const ends = script("ends", `printf '%s\\n' ${lines.map((line) => `'${line}'`).join(" ")} >&2; exit 1`);
			const start = Date.now();
			const { status, said } = run("launch --headless", { as: ends });
			assert.equal(status, 1);
			assert.ok(said.endsWith(`Chrome ended before it was ready. It said: ${reason}\n`), said);
			assert.ok(Date.now() - start < 10_000, "it waited for a Chrome that had ended");
		});

	// As Chrome on Windows may do.
	test("a Chrome that hands over to another process, and ends well, is waited for", async () => {
		await reset();
		const hands = script("hands", `(sleep 0.5; exec "${chrome}" "$@") & exit 0`);
		const { status, said } = run("launch --headless", { as: hands });
		assert.equal(status, 0, said);
		assert.match(run("launch --kill").said, /Stopped Chrome/);
	});

	// Recurrence (2027-01-01): with the screen locked, a visible Chrome on Wayland never opens its port. The launchers
	// gave up on it but left it running on the shared profile, and the next headless search could not start.
	describe("with a Chrome that does not get ready", () => {
		before(() => edit(copy.path("src", "search", "launcher.mjs"), "READY_MS = 15_000", "READY_MS = 500"));
		for (const command of ["launch --headless", "visible", "launch-visible", "gschrome launch-visible"])
			test(`${command}: stops it`, async () => {
				await reset();
				const { status, pid, said } = run(command, { as: stuck });
				assert.ok(pid, said);
				await ended(pid);
				assert.equal(status, 1);
				assert.match(said, /did not become ready/);
				assert.ok(!alive(pid), "it still runs");
			});
	});
});
