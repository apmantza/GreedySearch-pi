// extractors/selectors.mjs
// Centralized CSS selectors for all engines.
// Update selectors here when a site changes its UI.

export const SELECTORS = {
	// ──────────────────────────────────────────────
	// Perplexity (perplexity.ai)
	// ──────────────────────────────────────────────
	perplexity: {
		// Composer is a Lexical contenteditable (2026-12 redesign): the old
		// `#ask-input` id is gone and no <textarea> exists. Exactly one
		// `div[data-lexical-editor]` exists on the homepage, so the
		// structural selector stays language-agnostic.
		input: 'div[data-lexical-editor="true"][contenteditable="true"]',
		// Note: copy button found via JS in extractor (language-agnostic)
		copyButton: null,
		sourceItem: "[data-pplx-citation-url]",
		sourceLink: "a",
		consent: "#onetrust-accept-btn-handler",
	},

	// ──────────────────────────────────────────────
	// Google AI Mode (google.com/search?udm=50)
	// ──────────────────────────────────────────────
	google: {
		answerContainer: ".pWvJNd",
		// AI Mode citations often use relative /goto?url=<opaque> links.
		sourceLink: 'a[href^="http"], a[href^="/goto?url="]',
		sourceExclude: ["google.", "gstatic", "googleapis"],
		sourceHeadingParent: "[data-snhf]",
		consent: '#L2AGLb, button[jsname="b3VHJd"], .tHlp8d',
	},

	// ──────────────────────────────────────────────
	// Gemini (gemini.google.com/app)
	// ──────────────────────────────────────────────
	gemini: {
		// Two layouts are live at once; see gemini-page.mjs.
		input: 'rich-textarea .ql-editor, [data-test-id="prompt-input"]',
		response: 'model-response, [data-test-id="model-response"]',
		stopButton: '[data-test-id="stop-button"]',
		// Language-agnostic: use Material icon data attributes (work across locales)
		copyButton: 'button:has(mat-icon[data-mat-icon-name="copy"])',
		sendButton:
			'button:has(mat-icon[data-mat-icon-name="arrow_upward"]), [data-test-id="send-button"], .send-button',
		sourcesSidebarButton: "button.legacy-sources-sidebar-button",
		sourcesExclude: ["gemini.google", "gstatic", "google.com/search"],
		citationButtonPattern: 'button[aria-label*="citation from"]',
		// For parsing citation aria-labels: "View source details for citation from {name}. Opens side panel."
		// Bounded + non-overlapping character classes to prevent ReDoS
		citationNameRegex: /from\s{1,20}([^.]{1,200})\.\s/,
	},
};
