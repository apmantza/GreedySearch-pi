// The plugin's words.

import { greedySearchPlugin } from "./plugin.ts";

export const messages = greedySearchPlugin.messages({
	en: {
		kindTitle: "Greedy Search",
		tickRead: "View settings",
		tickUse: "Use Greedy Search",
		tickEdit: "Edit settings",
		toolsNote: "Agents here and below may search the web with a local Chrome (no API keys).",
		toolsHidden: "Off here: agents here and below get no Greedy Search tool.",
		search: "Search",
		searchLine: "Ask Perplexity, Google AI, ChatGPT and Gemini for a second opinion, or for cited research.",
		optionsHeading: "Options",
		localeLabel: "Default locale",
		localePlaceholder: "This machine's",
		visible: "Visible Chrome",
		visibleLine: "Show the Chrome window by default (useful for login/captcha). Headless is faster and default.",
		cardSearched: (query: string) => `Searched for ${query}`,
		cardSearching: (query: string) => `Searching for ${query}`,
		cardResearched: (query: string) => `Researched ${query}`,
		cardResearching: (query: string) => `Researching ${query}`,
		countResults: (count: number) => (count === 1 ? "1 result" : `${count} results`),
		countSources: (count: number) => (count === 1 ? "1 source" : `${count} sources`),
		sumSearch: (count: number, place: "first" | "later") => `${place === "first" ? "S" : "s"}earched${count === 1 ? "" : ` ${count} times`}`,
		manualVerification: "Manual verification required",
	},
});
