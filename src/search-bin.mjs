// Where the search CLI is. Pi Roam builds roam/ into a script with no import.meta.url of its own, so the plugin
// asks the installed package, which chord.external keeps out of that build.
import { fileURLToPath } from "node:url";

export const SEARCH_BIN = fileURLToPath(new URL("../bin/search.mjs", import.meta.url));
