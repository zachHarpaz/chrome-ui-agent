# Chrome UI Agent

A Chrome Manifest V3 extension that lets you chat with an agent to reshape the current page locally for your workflow.

The extension does not rewrite the remote site. It injects scoped CSS, constrained DOM operations, Shadow-DOM widgets, and creative layers into the active tab — the extension-safe way to change how a page looks and behaves in the browser.

## What It Does

- Opens a Chrome side panel from the extension action.
- Reads a structured page summary, captures a viewport screenshot, and discovers regions across scroll positions.
- Detects the page's theme (light/dark, dominant accent color, font family) and passes it to the agent so generated UI blends in.
- Runs a multi-step **inspect → plan → patch → verify → repeat** loop with per-step undo.
- Renders generated widgets in a Shadow-DOM shell with a built-in chrome bar (drag, collapse, dismiss) and viewport-safe geometry.
- Falls back to a local rule engine when no API key is configured.
- Caches per-page rewrites when "Keep for this page" is enabled, so changes survive refresh.

## Two Widget Modes: Freeform And Preset

The agent has full creative freedom over how a widget looks. There is no house style.

**Freeform** (`widgetVariant: "free"` or omitted, with `css` provided): the model writes its own HTML and Shadow-DOM-scoped CSS. Any modern CSS works inside the widget — gradients, masks, blur, custom keyframes, container queries, system fonts. Position is set via `anchor`:

```json
{
  "action": "insertWidget",
  "label": "Terminal",
  "anchor": { "position": "fixed", "right": "20px", "bottom": "20px", "width": "360px", "height": "240px" },
  "css": ":host { font-family: ui-monospace, monospace; }\n.term { background: #061106; color: #6ade6a; padding: 12px; border: 1px solid #1f3a1f; border-radius: 4px; height: 100%; }\n.caret { animation: blink 1s steps(1) infinite; }\n@keyframes blink { 50% { opacity: 0; } }",
  "html": "<div class=\"term\">$ status<br/>3 sections, 2 forms<span class=\"caret\">_</span></div>"
}
```

**Preset** (`widgetVariant` set to one of seven productivity layouts): the harness adds a sensible glass card, helper classes, and a draggable chrome bar. Use this when speed matters more than vibe.

| Preset             | Where it docks       | Best for                                     |
| ------------------ | -------------------- | -------------------------------------------- |
| `commandDock`      | bottom centered      | search + quick actions                       |
| `focusPanel`       | right side, top      | the current task with 2–4 controls           |
| `actionRail`       | right edge, vertical | icon + label rail of repeated actions        |
| `summaryCockpit`   | top centered         | KPI / status cockpit                         |
| `inspectorPanel`   | left side, top       | page navigator / detail inspector            |
| `inlineToolbar`    | top centered, thin   | breadcrumb-style toolbar                     |
| `quickToolbar`     | bottom-right corner  | compact launcher                             |

Widgets receive page-aware CSS variables (`--uia-text`, `--uia-surface`, `--uia-accent`, `--uia-page-font`, etc.) so freeform CSS can opt into matching the page, or ignore them and pick its own palette.

## Stateful Widgets: `data-uia-action`

Widget HTML can carry `data-uia-action` attributes that the content script wires up after sanitization — no model-generated JavaScript involved.

| Action          | Targeting                                            | What it does                                          |
| --------------- | ---------------------------------------------------- | ----------------------------------------------------- |
| `dismiss`       | —                                                    | closes the widget                                     |
| `collapse`      | —                                                    | toggles collapsed state                               |
| `toggle`        | `data-uia-target="<selector inside widget>"`         | toggles `[hidden]` on matched elements (accordions)   |
| `swap`          | `data-uia-target` + `data-uia-group` + `data-uia-buttons` | shows one panel from a group, marks button active (tabs) |
| `page-click`    | `data-uia-target="<page selector>"`                  | clicks a real page element                            |
| `page-scroll`   | `data-uia-target="<page selector>"`                  | smooth-scrolls page to that element                   |
| `page-focus`    | `data-uia-target="<page selector>"`                  | focuses a page input                                  |
| `page-hide`     | `data-uia-target="<page selector>"`                  | hides a page element                                  |
| `open`          | `data-uia-href="https://..."`                        | opens URL in a new tab                                |

This is enough to build expandable accordions, tabbed inspectors, filter chips that operate the host page, custom navigation, etc., without ever evaluating model code.

## Load Locally

1. Open `chrome://extensions`.
2. Enable Developer mode.
3. Click "Load unpacked".
4. Select this repository folder.
5. Open a regular web page and click the extension icon.

## Configure The Agent

Open settings from the gear button. Configure:

- **OpenAI API key** — kept in Chrome sync storage, used only when you run the agent.
- **Model** — default `gpt-4.1-mini`.
- **Max steps per run** — 2 to 10, default 6.
- **Reasoning effort** — applied automatically when the model name looks like an o-series / reasoning model.

Without a key the extension still runs a small local rule engine that handles common intents (compact, focus, dock, dark, emphasize).

If the OpenAI API returns a temporary `5xx` or `429`, the extension retries with backoff and then falls back to the local rule engine with a concise error message instead of dumping HTML into the chat.

## Agent Loop

Each run is a bounded loop. At every step the agent can:

1. Return a **plan** (no operations, just rationale) — the harness shows the plan and continues.
2. Return a **patch** (CSS + operations + behaviors) — the harness applies it, snapshots the prior state, runs a page-health check, and rolls back if the page got worse.
3. Return **done** with no operations — the harness verifies the request is satisfied and stops.

The side panel renders each step as a card with the design intent, summary, chips (operations / matched elements / confidence / widget count), expandable raw patch JSON, and a per-step Undo button that pops just that step's snapshot off the stack.

You can press **Stop** mid-run; the harness completes the current step and exits cleanly.

## Patch Contract

The model must return JSON only:

```json
{
  "summary": "short user-facing summary",
  "rationale": "why this step helps; for plan steps, the plan",
  "design": {
    "intent": "design intent",
    "surface": "main UI surface created or improved",
    "qualityBar": "what makes the result polished"
  },
  "done": false,
  "confidence": 0.0,
  "css": "scoped CSS",
  "operations": [
    {
      "action": "hide|remove|rename|emphasize|compact|moveToTop|insertWidget|createCreativeLayer|createFreeformLayer|replaceRegion|appendToRegion|restyleRegion",
      "selector": "CSS selector",
      "text": "rename target text",
      "html": "sanitized inner HTML (data-uia-action attributes wired by harness)",
      "style": "region style (restyleRegion only)",
      "css": "Shadow-DOM-scoped CSS for the widget or layer internals",
      "anchor": { "position": "fixed", "top": "20px", "right": "20px", "width": "320px", "height": "auto", "transform": "...", "zIndex": 2147483646 },
      "chrome": false,
      "useDefaults": false,
      "position": "fixedTop|fixedBottom",
      "label": "widget label",
      "widgetVariant": "free|commandDock|focusPanel|actionRail|summaryCockpit|inspectorPanel|inlineToolbar|quickToolbar",
      "animation": "drift|orbit|pulse|shimmer|float",
      "size": 88,
      "pointerEvents": "none|auto"
    }
  ],
  "behaviors": [
    { "recipe": "focusFirstField|clickSelector|scrollToSelector", "selector": "optional CSS selector" }
  ],
  "checks": ["short verifiable claim"]
}
```

Arbitrary inline JavaScript is never executed. Behavior recipes cover common workflow actions (focus first form field, click a selector, scroll to a selector) without evaluating model-generated code. The harness rejects patches that hide top-level containers, create empty widgets, or override widget layout properties.

## Persistence

When "Keep for this page" is enabled the extension stores the aggregated CSS and DOM/widget operations under a normalized URL (origin + pathname). On refresh the content script reapplies the saved rewrite. The Reset button clears both the live patch and the saved patch for that page.

## Files

- `manifest.json` — Chrome MV3 manifest.
- `src/background.js` — side panel setup, active-tab lookup, screenshot capture, content-script injection.
- `src/contentScript.js` — page inspection, theme detection, CSS injection, DOM operations, Shadow-DOM widget renderer with drag/collapse/dismiss, snapshot-based per-step undo, page-health probe.
- `src/sidepanel.html` — chat UI skeleton.
- `src/sidepanel.js` — agent harness (plan/patch/verify loop, step cards, per-step undo, stop, stream of status, model retries, local fallback).
- `src/options.html` / `src/options.js` — settings (API key, model, max steps, reasoning effort).
- `src/styles.css` — light/dark theme for the side panel and settings.
