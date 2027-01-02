// src/utils/system-cmds.mjs — Resolve system utilities to absolute paths
//
// Using absolute paths for system commands prevents PATH-injection risks
// and satisfies SonarCloud security hotspot requirements.

import { existsSync } from "node:fs";
import { platform } from "node:os";
import { join } from "node:path";

/**
 * Resolve the absolute path of a system utility.
 * On Windows, checks System32. On Unix, checks standard bin/sbin paths.
 * Falls back to the bare command name if no absolute path is found
 * (last resort — will still trigger SonarCloud but prevents breakage).
 *
 * @param {string} cmd - Command name (e.g. "netstat", "powershell")
 * @returns {string} Absolute path or bare command name as fallback
 */
export function resolveSystemCmd(cmd) {
	const isWin = platform() === "win32";
	const systemRoot = process.env.SystemRoot || "C:\\Windows";

	const knownPaths = {
		win32: {
			powershell: join(
				systemRoot,
				"System32",
				"WindowsPowerShell",
				"v1.0",
				"powershell.exe",
			),
			powershell_ise: join(
				systemRoot,
				"System32",
				"WindowsPowerShell",
				"v1.0",
				"powershell_ise.exe",
			),
			netstat: join(systemRoot, "System32", "netstat.exe"),
			taskkill: join(systemRoot, "System32", "taskkill.exe"),
			tasklist: join(systemRoot, "System32", "tasklist.exe"),
			cmd: join(systemRoot, "System32", "cmd.exe"),
		},
		unix: {
			ps: "/usr/bin/ps",
			lsof: "/usr/bin/lsof",
			ss: "/usr/sbin/ss",
			grep: "/usr/bin/grep",
			kill: "/usr/bin/kill",
		},
	};

	const paths = isWin ? knownPaths.win32 : knownPaths.unix;
	const lower = cmd.toLowerCase();

	if (paths[lower] && existsSync(paths[lower])) {
		return paths[lower];
	}

	// Try alternative: maybe cmd.exe with /c
	if (isWin && lower === "netstat") {
		const altPath = join(systemRoot, "Sysnative", "netstat.exe");
		if (existsSync(altPath)) return altPath;
	}

	// For Unix shell pipelines (lsof ... || ss ...), the commands are run
	// via shell so we can't easily replace them.
	return cmd;
}
