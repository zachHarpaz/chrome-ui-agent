const messagesEl = document.querySelector("#messages");
const pageLabelEl = document.querySelector("#pageLabel");
const pageMetaEl = document.querySelector("#pageMeta");
const statusEl = document.querySelector("#status");
const statusDotEl = document.querySelector("#statusDot");
const formEl = document.querySelector("#promptForm");
const promptEl = document.querySelector("#prompt");
const resetButton = document.querySelector("#resetButton");
const settingsButton = document.querySelector("#settingsButton");
const discoverButton = document.querySelector("#discoverButton");
const undoButton = document.querySelector("#undoButton");
const persistToggle = document.querySelector("#persistToggle");
const stopButton = document.querySelector("#stopButton");

const STORAGE_KEY = "savedPagePatches";
const MODEL_RETRY_DELAYS = [600, 1400];
const DEFAULT_MAX_STEPS = 6;

let activeTabId = null;
let pageContext = null;
let runState = { running: false, abort: false };
let conversationHistory = [];

const SYSTEM_PROMPT_CORE = `You are a browser UI adaptation agent with broad creative freedom. Your job is to reshape the current webpage locally for the user's workflow using safe CSS, constrained DOM operations, scoped Shadow-DOM widgets, and creative layers.

There is NO mandatory house style. Build whatever visual style fits the user's request:
glassmorphism HUD, neumorphic dashboard, brutalist sticky note, retro green-on-black terminal,
cyberpunk neon strip, Notion-style sidebar, Linear command palette, Apple-style sheet,
art-zine collage, hand-drawn doodle, isometric panel, magazine pull-quote, OS-style window,
chunky Y2K UI, monochrome devtools, pastel kawaii, blueprint schematic — whatever the user
imagines, design it. Match (or playfully break) the page's typography and palette as the request demands.

You operate as a multi-step agent. Each step you receive:
(1) the user request and conversation,
(2) a structural page summary,
(3) a screenshot of the visible viewport,
(4) a region/clone map and a detected page theme (light/dark, dominant accent, font family),
(5) a history of previous patches with quality/health results.

Decide whether the page already satisfies the request. Otherwise apply the smallest patch that meaningfully advances the design.

Ground rules:
- Prefer real page transformations (restyleRegion, replaceRegion, appendToRegion) when the user wants to change the page itself; use insertWidget for floating helper surfaces; use createCreativeLayer / createFreeformLayer for ambient or full-viewport visual effects.
- Never hide html, body, main, or the largest content container.
- Never request scripts, network calls, password/payment fields, or arbitrary inline JavaScript.
- Use specific page-derived labels and copy. No filler like "Feature 1" or "Click me".
- 1-2 strong design moves per step beats 5 weak ones.

Return JSON only. No prose outside JSON.`;

const DESIGN_RUBRIC = `Widgets are Shadow-DOM hosted, so any modern CSS is safe inside them: gradients, blur, masks, filters, custom @keyframes, container queries, grid, flex, transforms, system fonts. You have two modes:

MODE A — Freeform widget (default for stylistic requests):
- Pass operation.html with whatever HTML structure you want.
- Pass operation.css with full Shadow-DOM-scoped CSS. The harness exposes CSS variables you may use:
  --uia-page-font, --uia-text, --uia-text-muted, --uia-text-dim, --uia-surface, --uia-surface-muted,
  --uia-surface-soft, --uia-border, --uia-border-strong, --uia-accent, --uia-accent-soft,
  --uia-accent-ink, --uia-primary-bg, --uia-primary-fg, --uia-secondary-bg, --uia-secondary-fg,
  --uia-shadow.
- Pass operation.anchor to position freely: { position:"fixed"|"absolute", top|right|bottom|left:"20px|10vh|...", width|height|maxWidth|maxHeight:"...", transform:"...", zIndex }. The harness clamps into the viewport.
- Set widgetVariant:"free" (or omit it) for no preset styling.
- Set chrome:true if you want the built-in drag/collapse/dismiss header. Default off in freeform.
- Style examples that work great as freeform:
  * Terminal: monospace, #0a0e0a bg, #6ade6a text, scanline ::after, blinking caret
  * Brutalist note: #fef9c3 bg, 2px solid #000, hard 0/0 border-radius, rotated -2deg, hand-drawn-feel font stack
  * Glass HUD: backdrop-filter: blur(20px) saturate(160%), 1px white border, soft rgba surface
  * Neon strip: linear-gradient(90deg, ...), text-shadow glow, animated hue-rotate
  * Skeuomorphic notepad: paper texture via repeating-linear-gradient, red margin line, slight rotation
  * Mac-style window: #f5f5f7 with three colored circles for traffic lights, San Francisco font stack
  * Hand-drawn: jittery border via box-shadow stack, Caveat / handwritten font fallback

MODE B — Preset widget (for productivity surfaces where speed matters more than vibe):
Pick widgetVariant and the harness adds a sensible glass card with helper classes:
- commandDock (bottom centered), focusPanel (right side), actionRail (right edge vertical),
  summaryCockpit (top centered), inspectorPanel (left side), inlineToolbar (thin top), quickToolbar (bottom-right).
Inside, you may use the helper classes (still scoped to the widget shadow): .ui-agent-widget__title,
.ui-agent-widget__subtitle, .ui-agent-widget__body, .ui-agent-widget__grid, .ui-agent-widget__item,
.ui-agent-widget__item-label, .ui-agent-widget__item-value, .ui-agent-widget__list, .ui-agent-widget__actions,
.ui-agent-widget__btn--secondary, .ui-agent-widget__btn--ghost, .ui-agent-widget__row, .ui-agent-widget__divider,
.ui-agent-widget__pill, .ui-agent-widget__kbd. The chrome bar is added automatically.

INTERACTIONS — widgets can be stateful via data attributes (handled by the harness, no JS needed from you):
- data-uia-action="dismiss" — close this widget
- data-uia-action="collapse" — toggle collapsed state of this widget
- data-uia-action="toggle" data-uia-target="<selector inside widget>" — toggle [hidden] on matched elements (use for accordions, tabs, expand/collapse panels)
- data-uia-action="swap" data-uia-target="<selector inside widget>" data-uia-group="<sibling selector>" data-uia-buttons="<button group selector>" — show one panel from a group, hide the rest, mark this button active (perfect for tabs)
- data-uia-action="page-click" data-uia-target="<page selector>" — click a real page element
- data-uia-action="page-scroll" data-uia-target="<page selector>" — smooth-scroll the page to an element
- data-uia-action="page-focus" data-uia-target="<page selector>" — focus a page input
- data-uia-action="page-hide" data-uia-target="<page selector>" — hide a page element
- data-uia-action="open" data-uia-href="https://..." — open URL in new tab

Hierarchy, density, type, motion still matter — design with intent, not decoration. Prefer one dominant element per surface. Use the page's font family unless the chosen vibe explicitly calls for a different one. Empty space is design.`;

const HARNESS_RULES = `Harness rules:
- The output schema is fixed (see below). Unknown fields are ignored.
- For each step pick the highest-impact safe move. Then return done:true once the request is satisfied.
- If a previous step rolled back, change strategy — do not repeat the same selector/operation.
- Confidence: 0.0-1.0. The harness uses confidence to decide when to stop early.
- A "plan" step is allowed: send done:false, no operations, no css, but include rationale describing the plan; the harness will surface it to the user and continue.

Output schema (JSON only):
{
  "summary": "short user-facing summary of THIS step",
  "rationale": "why this step helps; if planning, the plan",
  "design": { "intent": "string", "surface": "string", "qualityBar": "string" },
  "done": false,
  "confidence": 0.0,
  "css": "page-level scoped CSS string",
  "operations": [
    { "action": "hide|remove|rename|emphasize|compact|moveToTop|insertWidget|createCreativeLayer|createFreeformLayer|replaceRegion|appendToRegion|restyleRegion",
      "selector": "CSS selector",
      "text": "rename target text",
      "html": "sanitized inner HTML (data-uia-action attributes wired by harness)",
      "style": "region style (restyleRegion only)",
      "css": "Shadow-DOM-scoped CSS for the widget or layer internals",
      "anchor": { "position":"fixed", "top":"20px", "right":"20px", "width":"320px", "height":"auto", "transform":"...", "zIndex": 2147483646 },
      "chrome": false,
      "useDefaults": false,
      "position": "fixedTop|fixedBottom",
      "label": "widget label",
      "widgetVariant": "free|commandDock|focusPanel|actionRail|summaryCockpit|inspectorPanel|inlineToolbar|quickToolbar",
      "animation": "drift|orbit|pulse|shimmer|float",
      "size": 88,
      "pointerEvents": "none|auto" }
  ],
  "behaviors": [ { "recipe": "focusFirstField|clickSelector|scrollToSelector", "selector": "CSS selector" } ],
  "checks": ["short verifiable claim"]
}`;

const SYSTEM_PROMPT = `${SYSTEM_PROMPT_CORE}\n\n${DESIGN_RUBRIC}\n\n${HARNESS_RULES}`;

function setStatus(text, mode = "idle") {
  statusEl.textContent = text;
  if (statusDotEl) {
    statusDotEl.dataset.mode = mode;
  }
}

function nowStamp() {
  const date = new Date();
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}:${String(date.getSeconds()).padStart(2, "0")}`;
}

function addUserMessage(text) {
  const article = document.createElement("article");
  article.className = "message message--user";
  article.innerHTML = `<div class="message__bubble"></div><div class="message__meta">${nowStamp()}</div>`;
  article.querySelector(".message__bubble").textContent = text;
  messagesEl.appendChild(article);
  messagesEl.scrollTop = messagesEl.scrollHeight;
  return article;
}

function addAgentMessage(text, kind = "info") {
  const article = document.createElement("article");
  article.className = `message message--agent message--${kind}`;
  article.innerHTML = `<div class="message__avatar" aria-hidden="true">UI</div><div class="message__body"><div class="message__bubble"></div><div class="message__meta">${nowStamp()}</div></div>`;
  article.querySelector(".message__bubble").textContent = text;
  messagesEl.appendChild(article);
  messagesEl.scrollTop = messagesEl.scrollHeight;
  return article;
}

function startRunPanel(prompt) {
  const wrap = document.createElement("article");
  wrap.className = "run-panel";
  wrap.innerHTML = `
    <header class="run-panel__head">
      <span class="run-panel__pill" data-state="active">Run</span>
      <span class="run-panel__title"></span>
    </header>
    <ol class="run-panel__steps"></ol>
    <footer class="run-panel__foot" hidden>
      <span class="run-panel__summary"></span>
    </footer>
  `;
  wrap.querySelector(".run-panel__title").textContent = prompt;
  messagesEl.appendChild(wrap);
  messagesEl.scrollTop = messagesEl.scrollHeight;
  return wrap;
}

function appendStepCard(runPanel, index, total, statusText) {
  const li = document.createElement("li");
  li.className = "step-card";
  li.dataset.state = "active";
  li.dataset.index = String(index);
  li.innerHTML = `
    <header class="step-card__head">
      <span class="step-card__index">${index}/${total}</span>
      <span class="step-card__title">${statusText || "Working..."}</span>
      <span class="step-card__status" data-state="active">●</span>
    </header>
    <p class="step-card__intent"></p>
    <p class="step-card__summary"></p>
    <div class="step-card__chips"></div>
    <div class="step-card__details" hidden>
      <pre class="step-card__pre"></pre>
    </div>
    <footer class="step-card__actions">
      <button type="button" class="step-card__btn step-card__btn--toggle">Details</button>
      <button type="button" class="step-card__btn step-card__btn--undo" disabled>Undo step</button>
    </footer>
  `;
  runPanel.querySelector(".run-panel__steps").appendChild(li);
  messagesEl.scrollTop = messagesEl.scrollHeight;

  li.querySelector(".step-card__btn--toggle").addEventListener("click", () => {
    const details = li.querySelector(".step-card__details");
    details.hidden = !details.hidden;
  });

  return li;
}

function chipHTML(label, kind = "info") {
  return `<span class="chip chip--${kind}">${label}</span>`;
}

function updateStepCard(card, { state, intent, summary, chips, details, undoEnabled }) {
  if (state) {
    card.dataset.state = state;
    card.querySelector(".step-card__status").dataset.state = state;
  }
  if (intent !== undefined) card.querySelector(".step-card__intent").textContent = intent || "";
  if (summary !== undefined) card.querySelector(".step-card__summary").textContent = summary || "";
  if (chips) card.querySelector(".step-card__chips").innerHTML = chips.map(({ label, kind }) => chipHTML(label, kind)).join("");
  if (details !== undefined) card.querySelector(".step-card__pre").textContent = details || "";
  if (undoEnabled !== undefined) card.querySelector(".step-card__btn--undo").disabled = !undoEnabled;
}

function finalizeRunPanel(runPanel, finalSummary, kind = "ok") {
  const pill = runPanel.querySelector(".run-panel__pill");
  pill.dataset.state = kind;
  pill.textContent = kind === "ok" ? "Done" : kind === "stopped" ? "Stopped" : "Failed";
  const foot = runPanel.querySelector(".run-panel__foot");
  foot.hidden = false;
  runPanel.querySelector(".run-panel__summary").textContent = finalSummary;
}

function chromeSend(message) {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage(message, (response) => {
      const error = chrome.runtime.lastError;
      if (error) reject(new Error(error.message));
      else resolve(response);
    });
  });
}

function rawTabSend(tabId, message) {
  return new Promise((resolve, reject) => {
    chrome.tabs.sendMessage(tabId, message, (response) => {
      const error = chrome.runtime.lastError;
      if (error) reject(new Error(error.message));
      else resolve(response);
    });
  });
}

async function ensureContentScript(tabId) {
  try {
    await rawTabSend(tabId, { type: "PING_UI_AGENT" });
    return;
  } catch {
    const injection = await chromeSend({ type: "INJECT_CONTENT_SCRIPT", tabId });
    if (!injection?.ok) throw new Error(injection?.error || "Could not inject the page agent into this tab.");
  }
}

async function tabSend(tabId, message) {
  await ensureContentScript(tabId);
  return rawTabSend(tabId, message);
}

function pagePatchKey(url) {
  try {
    const parsed = new URL(url);
    return `${parsed.origin}${parsed.pathname}`;
  } catch {
    return String(url || "").split("#")[0].split("?")[0];
  }
}

async function getSettings() {
  return chrome.storage.sync.get({
    apiKey: "",
    model: "gpt-4.1-mini",
    maxSteps: DEFAULT_MAX_STEPS,
    reasoning: "auto"
  });
}

async function refreshActivePage() {
  const tab = await chromeSend({ type: "GET_ACTIVE_TAB" });
  activeTabId = tab?.tabId || null;

  if (!activeTabId || !tab.url || /^(chrome|chrome-extension|edge|about):/.test(tab.url)) {
    pageContext = null;
    pageLabelEl.textContent = "No editable page connected";
    if (pageMetaEl) pageMetaEl.textContent = "Open a normal web page to begin.";
    setStatus("Open a regular web page to begin.", "warn");
    return;
  }

  pageLabelEl.textContent = tab.title || tab.url;
  if (pageMetaEl) pageMetaEl.textContent = new URL(tab.url).hostname;
  const response = await tabSend(activeTabId, { type: "GET_PAGE_CONTEXT" });
  pageContext = response.context;
  setStatus(`Connected to ${new URL(tab.url).hostname} · ${pageContext?.theme?.mode || "light"} theme`, "idle");
}

function localPatch(prompt, context) {
  const lower = prompt.toLowerCase();
  const operations = [];
  const css = [];
  const intents = [];

  if (lower.includes("compact") || lower.includes("dense") || lower.includes("tighter")) {
    intents.push("density");
    css.push(`
      body * { line-height: 1.3 !important; }
      main, section, article, aside, nav, header, footer {
        gap: 8px !important;
        margin-block: 8px !important;
        padding-block: 8px !important;
      }
    `);
  }

  if (lower.includes("hide") || lower.includes("distraction") || lower.includes("focus") || lower.includes("clean")) {
    intents.push("focus");
    css.push(`
      [aria-label*="ad" i], [class*="ad-" i], [id*="ad-" i],
      [class*="promo" i], [class*="newsletter" i], [class*="subscribe" i],
      [class*="cookie" i], [class*="banner" i] { display: none !important; }
    `);
  }

  if (lower.includes("dark")) {
    intents.push("dark mode");
    css.push(`
      html { filter: invert(0.92) hue-rotate(180deg); }
      img, video, picture, [style*="background-image"] { filter: invert(1) hue-rotate(180deg); }
    `);
  }

  if (lower.includes("emphasize") || lower.includes("highlight") || lower.includes("primary")) {
    intents.push("emphasize");
    context.actions?.slice(0, 3).forEach((action) => {
      operations.push({ action: "emphasize", selector: action.selector });
    });
  }

  if (lower.includes("dock") || lower.includes("workspace") || lower.includes("workflow") || lower.includes("widget")) {
    intents.push("dock");
    const headingLines = (context.headings || [])
      .slice(0, 3)
      .map((h, i) => `<li data-uia-action="page-scroll" data-uia-target="${h.selector}" tabindex="0"><span>${h.text.slice(0, 60)}</span><kbd>${i + 1}</kbd></li>`)
      .join("");
    const actionButtons = (context.actions || [])
      .slice(0, 3)
      .map((a) => `<button type="button" class="ui-agent-widget__btn--secondary" data-uia-action="page-click" data-uia-target="${a.selector}">${(a.text || "Action").slice(0, 28)}</button>`)
      .join("");

    operations.push({
      action: "insertWidget",
      widgetVariant: "commandDock",
      chrome: true,
      label: "Workflow dock",
      html: `
        <div class="ui-agent-widget__title">${(context.title || "This page").slice(0, 64)}</div>
        <p class="ui-agent-widget__subtitle">${context.headings?.length || 0} sections · ${context.actions?.length || 0} actions detected</p>
        ${headingLines ? `<ul class="ui-agent-widget__list">${headingLines}</ul>` : ""}
        <div class="ui-agent-widget__actions">${actionButtons || '<button type="button">Scan page</button>'}</div>
      `
    });
  }

  if (operations.length === 0 && css.length === 0) {
    intents.push("default polish");
    operations.push({
      action: "insertWidget",
      position: "fixedBottom",
      widgetVariant: "quickToolbar",
      label: "UI Agent",
      html: `
        <div class="ui-agent-widget__row">
          <span class="ui-agent-widget__pill">Local mode</span>
          <span style="font-size:11px;color:var(--uia-text-dim)">Add an API key for full agent</span>
        </div>
      `
    });
  }

  return {
    summary: `Local fallback applied (${intents.join(", ") || "no-op"}).`,
    rationale: "The local rule engine matches simple intents to safe CSS and a single workflow widget.",
    design: {
      intent: intents.join(" + ") || "Local stylistic improvement",
      surface: operations.find((o) => o.action === "insertWidget")?.widgetVariant || "page styling",
      qualityBar: "Conservative, reversible, page-preserving."
    },
    done: true,
    confidence: 0.55,
    css: css.join("\n"),
    operations,
    behaviors: [],
    checks: ["Local transformation applied without removing primary content."]
  };
}

function extractJson(text) {
  const trimmed = text.trim();
  if (trimmed.startsWith("{")) {
    try { return JSON.parse(trimmed); } catch {}
  }
  const fenced = trimmed.match(/```json\s*([\s\S]*?)```/i) || trimmed.match(/```\s*([\s\S]*?)```/);
  if (fenced) {
    try { return JSON.parse(fenced[1]); } catch {}
  }
  const match = trimmed.match(/\{[\s\S]*\}/);
  if (!match) throw new Error("The model did not return JSON.");
  return JSON.parse(match[0]);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function compactErrorBody(body) {
  const text = String(body || "")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  return text.slice(0, 260);
}

function shouldRetryStatus(status) {
  return status === 408 || status === 409 || status === 429 || status >= 500;
}

function trimContextForModel(context) {
  const { screenshot, pageClone, discovery, ...page } = context;
  const trimmedClone = pageClone?.regions
    ? { ...pageClone, regions: pageClone.regions.slice(0, 18) }
    : pageClone;

  return {
    page: {
      ...page,
      sections: page.sections?.slice(0, 12),
      actions: page.actions?.slice(0, 16),
      headings: page.headings?.slice(0, 12),
      forms: page.forms?.slice(0, 6),
      lists: page.lists?.slice(0, 8)
    },
    screenshot: screenshot?.available
      ? { available: true, timing: screenshot.timing, note: "The next input_image is the visible viewport screenshot for this step." }
      : { available: false, error: screenshot?.error || "No screenshot was captured." },
    discovery: discovery && discovery.available ? { stops: discovery.stops?.slice(0, 5), scrollHeight: discovery.scrollHeight } : undefined,
    pageClone: trimmedClone
  };
}

async function modelPatch(prompt, context, conversation) {
  const { apiKey, model, reasoning } = await getSettings();
  if (!apiKey) return localPatch(prompt, context);

  const modelContext = trimContextForModel(context);
  const userPayload = JSON.stringify({
    request: prompt,
    conversation: conversation.slice(-6),
    page: modelContext.page,
    pageClone: modelContext.pageClone,
    discovery: modelContext.discovery,
    screenshot: modelContext.screenshot
  });

  const content = [{ type: "input_text", text: userPayload }];

  if (context.screenshot?.dataUrl) {
    content.push({ type: "input_image", image_url: context.screenshot.dataUrl, detail: "low" });
  }

  const requestBody = {
    model,
    input: [
      { role: "system", content: SYSTEM_PROMPT },
      { role: "user", content }
    ]
  };

  if (reasoning && reasoning !== "auto" && /^o\d|reasoning|gpt-5|^o-/i.test(model)) {
    requestBody.reasoning = { effort: reasoning };
  }

  let lastFailure = null;

  for (let attempt = 0; attempt <= MODEL_RETRY_DELAYS.length; attempt += 1) {
    if (runState.abort) throw new Error("Run cancelled.");
    if (attempt > 0) {
      setStatus(`Model upstream blip. Retrying ${attempt}/${MODEL_RETRY_DELAYS.length}...`, "warn");
      await sleep(MODEL_RETRY_DELAYS[attempt - 1]);
    }

    let response;
    try {
      response = await fetch("https://api.openai.com/v1/responses", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
        body: JSON.stringify(requestBody)
      });
    } catch (error) {
      lastFailure = `Network error: ${error.message}`;
      continue;
    }

    if (response.ok) {
      const payload = await response.json();
      const output = payload.output_text || payload.output?.flatMap((item) => item.content || []).map((item) => item.text || "").join("\n");
      return extractJson(output || "");
    }

    const body = await response.text();
    lastFailure = `HTTP ${response.status}: ${compactErrorBody(body) || response.statusText}`;
    if (!shouldRetryStatus(response.status)) break;
  }

  throw new Error(`Model request failed after retries. ${lastFailure || "No response details available."}`);
}

async function modelPatchWithFallback(prompt, context, conversation) {
  try {
    return await modelPatch(prompt, context, conversation);
  } catch (error) {
    if (!String(error.message).includes("after retries")) throw error;
    return {
      ...localPatch(prompt, context),
      summary: `Upstream API error, falling back to local rules. ${error.message}`
    };
  }
}

function normalizeAnchor(anchor) {
  if (!anchor || typeof anchor !== "object") return undefined;
  const out = {};
  const allowedKeys = ["position", "top", "right", "bottom", "left", "width", "height", "minWidth", "maxWidth", "minHeight", "maxHeight", "transform", "zIndex"];
  allowedKeys.forEach((key) => {
    if (anchor[key] !== undefined && anchor[key] !== null) out[key] = anchor[key];
  });
  return Object.keys(out).length ? out : undefined;
}

function normalizePatch(rawPatch) {
  const allowedWidgetVariants = new Set(["free", "commandDock", "focusPanel", "actionRail", "summaryCockpit", "inspectorPanel", "inlineToolbar", "quickToolbar"]);
  const operations = Array.isArray(rawPatch.operations)
    ? rawPatch.operations.map((operation) => {
        const variant = allowedWidgetVariants.has(operation.widgetVariant) ? operation.widgetVariant : (operation.action === "insertWidget" ? "free" : undefined);
        return {
          ...operation,
          widgetVariant: variant,
          animation: ["drift", "orbit", "pulse", "shimmer", "float"].includes(operation.animation) ? operation.animation : "drift",
          pointerEvents: operation.pointerEvents === "auto" ? "auto" : "none",
          size: Math.max(24, Math.min(180, Number(operation.size) || 88)),
          anchor: normalizeAnchor(operation.anchor),
          chrome: operation.chrome === true ? true : operation.chrome === false ? false : undefined,
          useDefaults: operation.useDefaults === true ? true : operation.useDefaults === false ? false : undefined,
          css: typeof operation.css === "string" ? operation.css.slice(0, 8000) : undefined
        };
      })
    : [];

  return {
    summary: String(rawPatch.summary || "").slice(0, 500),
    rationale: String(rawPatch.rationale || "").slice(0, 800),
    design: {
      intent: String(rawPatch.design?.intent || "Improve page workflow.").slice(0, 200),
      surface: String(rawPatch.design?.surface || "page adaptation").slice(0, 120),
      qualityBar: String(rawPatch.design?.qualityBar || "Compact, readable, specific, reversible.").slice(0, 200)
    },
    done: Boolean(rawPatch.done),
    confidence: Number.isFinite(Number(rawPatch.confidence)) ? Math.max(0, Math.min(1, Number(rawPatch.confidence))) : 0,
    css: typeof rawPatch.css === "string" ? rawPatch.css : "",
    operations,
    behaviors: Array.isArray(rawPatch.behaviors || rawPatch.javascript)
      ? (rawPatch.behaviors || rawPatch.javascript)
          .map((item) => ({
            recipe: String(item.recipe || item.label || "").slice(0, 80),
            selector: String(item.selector || "").slice(0, 500)
          }))
          .filter((item) => item.recipe)
          .slice(0, 5)
      : [],
    checks: Array.isArray(rawPatch.checks) ? rawPatch.checks.map((check) => String(check).slice(0, 200)).slice(0, 6) : []
  };
}

async function captureVisibleScreenshot(timing) {
  const response = await chromeSend({ type: "CAPTURE_VISIBLE_TAB" });
  if (!response?.ok) {
    return { available: false, timing, error: response?.error || "Screenshot capture failed." };
  }
  return { available: true, timing, dataUrl: response.dataUrl };
}

async function getCurrentPageContext() {
  const response = await tabSend(activeTabId, { type: "GET_PAGE_CONTEXT" });
  if (!response?.ok) throw new Error(response?.error || "Could not inspect the page.");
  pageContext = response.context;
  return pageContext;
}

async function getPageHealth() {
  const response = await tabSend(activeTabId, { type: "GET_PAGE_HEALTH" });
  if (!response?.ok) return null;
  return response.health;
}

function evaluatePatchHealth(before, after) {
  if (!before || !after) return { ok: true };

  if (after.bodyTextLength < 80 && before.bodyTextLength > 500) {
    return { ok: false, reason: "Page lost most of its text content." };
  }

  if (after.visibleElementCount < Math.max(8, before.visibleElementCount * 0.35) && before.visibleElementCount > 20) {
    return { ok: false, reason: "Too many visible elements disappeared after the patch." };
  }

  if (after.actionCount === 0 && before.actionCount > 2) {
    return { ok: false, reason: "Page lost its visible actions." };
  }

  if (after.widgetCount > 4) {
    return { ok: false, reason: "Patch created too many agent widgets." };
  }

  if (after.creativeLayerCount > 3) {
    return { ok: false, reason: "Patch created too many creative layers." };
  }

  if (after.creativeLayerCount > before.creativeLayerCount && after.visibleCreativeLayerCount <= before.visibleCreativeLayerCount) {
    return { ok: false, reason: "Creative layer was created but no visible layer content was detected." };
  }

  if (after.widgetCount > before.widgetCount && after.visibleWidgetCount <= before.visibleWidgetCount) {
    return { ok: false, reason: "Widget was created but no visible widget was detected." };
  }

  if (after.offscreenWidgetCount > 0) {
    return { ok: false, reason: "An agent widget rendered outside the viewport." };
  }

  return { ok: true };
}

async function applyPatchWithQualityGate(patch) {
  const before = await getPageHealth();
  const result = await tabSend(activeTabId, { type: "APPLY_UI_PATCH", patch });
  if (!result.ok) return { ok: false, error: result.error, results: [] };

  await sleep(140);
  const after = await getPageHealth();
  const quality = evaluatePatchHealth(before, after);

  if (!quality.ok) {
    await tabSend(activeTabId, { type: "ROLLBACK_LAST_PATCH" });
    return { ok: false, rolledBack: true, results: result.results || [], quality, after };
  }

  return { ok: true, rolledBack: false, results: result.results || [], quality, after };
}

async function discoverCurrentPage() {
  const response = await tabSend(activeTabId, { type: "DISCOVER_PAGE" });
  if (!response?.ok) return { available: false, error: response?.error || "Discovery failed." };
  return { available: true, ...response.discovery };
}

async function cloneCurrentPageForAgent() {
  const response = await tabSend(activeTabId, { type: "CLONE_PAGE_FOR_AGENT" });
  if (!response?.ok) return { available: false, error: response?.error || "Page clone failed." };
  return { available: true, ...response.clone };
}

async function getCurrentPageState(timing, includeDiscovery = false) {
  const context = await getCurrentPageContext();
  const screenshot = await captureVisibleScreenshot(timing);
  const discovery = includeDiscovery ? await discoverCurrentPage() : undefined;
  const pageClone = includeDiscovery ? await cloneCurrentPageForAgent() : undefined;
  return { ...context, screenshot, discovery, pageClone };
}

function aggregatePersistedPatch(steps) {
  return {
    css: steps.map((step) => step.patch.css).filter(Boolean).join("\n\n"),
    operations: steps
      .filter((step) => !step.rolledBack && step.applied)
      .flatMap((step) => step.patch.operations || [])
      .filter((operation) => operation.action !== "replaceRegion"),
    behaviors: []
  };
}

async function savePatchForPage(prompt, steps) {
  if (!persistToggle.checked || !pageContext?.url) return;

  const key = pagePatchKey(pageContext.url);
  const stored = await chrome.storage.local.get({ [STORAGE_KEY]: {} });
  await chrome.storage.local.set({
    [STORAGE_KEY]: {
      ...stored[STORAGE_KEY],
      [key]: {
        prompt,
        url: pageContext.url,
        patch: aggregatePersistedPatch(steps),
        updatedAt: new Date().toISOString()
      }
    }
  });
}

async function clearSavedPatchForPage() {
  if (!pageContext?.url) return;

  const key = pagePatchKey(pageContext.url);
  const stored = await chrome.storage.local.get({ [STORAGE_KEY]: {} });
  const next = { ...stored[STORAGE_KEY] };
  delete next[key];
  await chrome.storage.local.set({ [STORAGE_KEY]: next });
}

async function undoLastPatch() {
  try {
    const result = await tabSend(activeTabId, { type: "ROLLBACK_LAST_PATCH" });
    if (!result?.ok) {
      addAgentMessage(result?.error || "Nothing to undo.", "warn");
      return false;
    }
    setStatus("Undid last step.", "ok");
    return true;
  } catch (error) {
    addAgentMessage(`Undo failed: ${error.message}`, "warn");
    return false;
  }
}

function patchIsNoop(patch) {
  return patch.done && !patch.css && (!patch.operations || patch.operations.length === 0) && (!patch.behaviors || patch.behaviors.length === 0);
}

function summarizeStepChips(step) {
  const chips = [];
  if (step.rolledBack) chips.push({ label: "rolled back", kind: "warn" });
  if (step.patch.done) chips.push({ label: "marked done", kind: "ok" });
  const opCount = step.patch.operations?.length || 0;
  if (opCount) chips.push({ label: `${opCount} op${opCount === 1 ? "" : "s"}`, kind: "info" });
  if (step.patch.css) chips.push({ label: "CSS", kind: "info" });
  if (step.patch.behaviors?.length) chips.push({ label: `${step.patch.behaviors.length} behavior(s)`, kind: "info" });
  if (step.matchedCount) chips.push({ label: `${step.matchedCount} matched`, kind: "info" });
  if (typeof step.patch.confidence === "number") chips.push({ label: `conf ${Math.round(step.patch.confidence * 100)}%`, kind: "muted" });
  if (step.health?.visibleWidgetCount) chips.push({ label: `${step.health.visibleWidgetCount} widget${step.health.visibleWidgetCount === 1 ? "" : "s"}`, kind: "muted" });
  return chips;
}

async function applyAgentPrompt(prompt) {
  if (!activeTabId || !pageContext) await refreshActivePage();
  if (!activeTabId || !pageContext) throw new Error("No editable tab is connected.");

  const { apiKey, maxSteps } = await getSettings();
  const stepBudget = Math.max(2, Math.min(10, Number(maxSteps) || DEFAULT_MAX_STEPS));
  const runPanel = startRunPanel(prompt);
  const steps = [];
  let finalSummary = "Run finished.";
  let finalKind = "ok";

  if (!apiKey) {
    const card = appendStepCard(runPanel, 1, 1, "Local fallback");
    const patch = normalizePatch(localPatch(prompt, pageContext));
    const result = await applyPatchWithQualityGate(patch);
    const matchedCount = (result.results || []).reduce((sum, item) => sum + item.count, 0);
    const step = { index: 1, patch, results: result.results || [], applied: !result.rolledBack, rolledBack: result.rolledBack, quality: result.quality, health: result.after, matchedCount };
    steps.push(step);

    updateStepCard(card, {
      state: result.rolledBack ? "warn" : "ok",
      intent: patch.design.intent,
      summary: patch.summary,
      chips: summarizeStepChips(step),
      details: JSON.stringify({ patch, result }, null, 2),
      undoEnabled: !result.rolledBack
    });
    card.querySelector(".step-card__btn--undo").addEventListener("click", async () => {
      const ok = await undoLastPatch();
      if (ok) updateStepCard(card, { state: "warn", chips: [{ label: "undone", kind: "warn" }], undoEnabled: false });
    });

    await getCurrentPageContext();
    finalSummary = "Local fallback completed. Add an API key in settings for the full multi-step agent.";
  } else {
    const history = [];

    for (let index = 1; index <= stepBudget; index += 1) {
      if (runState.abort) { finalSummary = "Run stopped by user."; finalKind = "stopped"; break; }
      const card = appendStepCard(runPanel, index, stepBudget, index === 1 ? "Inspecting & planning" : "Refining");
      setStatus(`Step ${index}/${stepBudget}: gathering page state...`, "active");

      let context;
      try {
        context = await getCurrentPageState(index === 1 ? "before_patch" : "after_previous_patch", index === 1);
      } catch (error) {
        updateStepCard(card, { state: "fail", summary: `Could not inspect page: ${error.message}`, chips: [{ label: "error", kind: "fail" }] });
        finalSummary = error.message;
        finalKind = "fail";
        break;
      }

      setStatus(`Step ${index}/${stepBudget}: planning patch...`, "active");

      let patch;
      try {
        patch = normalizePatch(await modelPatchWithFallback(prompt, {
          ...context,
          agent: {
            step: index,
            maxSteps: stepBudget,
            instruction: "If the inspected page already satisfies the request after previous patches, return done:true with no css, no operations, and no behaviors. Plan steps may return done:false with no operations and a rationale describing the plan."
          },
          agentHistory: history
        }, conversationHistory));
      } catch (error) {
        updateStepCard(card, { state: "fail", summary: `Model error: ${error.message}`, chips: [{ label: "error", kind: "fail" }] });
        finalSummary = error.message;
        finalKind = "fail";
        break;
      }

      const isPlanOnly = !patch.done && !patch.css && patch.operations.length === 0 && patch.behaviors.length === 0;
      if (isPlanOnly) {
        const planStep = { index, patch, results: [], applied: false, screenshotIncluded: Boolean(context.screenshot?.available), planOnly: true };
        steps.push(planStep);
        updateStepCard(card, {
          state: "info",
          intent: patch.design.intent,
          summary: patch.rationale || patch.summary || "Planning...",
          chips: [{ label: "plan", kind: "muted" }],
          details: JSON.stringify(patch, null, 2),
          undoEnabled: false
        });
        history.push({ step: index, summary: patch.summary, rationale: patch.rationale, planOnly: true });
        continue;
      }

      if (patchIsNoop(patch)) {
        const okStep = { index, patch, results: [], applied: false, screenshotIncluded: Boolean(context.screenshot?.available) };
        steps.push(okStep);
        updateStepCard(card, {
          state: "ok",
          intent: patch.design.intent,
          summary: patch.summary || "Page already satisfies the request.",
          chips: [{ label: "verified", kind: "ok" }],
          details: JSON.stringify(patch, null, 2),
          undoEnabled: false
        });
        finalSummary = patch.summary || "Verified the current page already satisfies the request.";
        break;
      }

      setStatus(`Step ${index}/${stepBudget}: applying patch & checking health...`, "active");
      const result = await applyPatchWithQualityGate(patch);
      const results = result.results || [];
      const matchedCount = results.reduce((sum, item) => sum + item.count, 0);
      const step = {
        index,
        patch,
        results,
        applied: result.ok && !result.rolledBack,
        screenshotIncluded: Boolean(context.screenshot?.available),
        rolledBack: result.rolledBack,
        quality: result.quality,
        health: result.after,
        matchedCount
      };
      steps.push(step);

      const stepKind = result.rolledBack ? "warn" : !result.ok ? "fail" : patch.done ? "ok" : "info";
      updateStepCard(card, {
        state: stepKind,
        intent: patch.design.intent,
        summary: result.rolledBack
          ? `Rolled back: ${result.quality?.reason || "page health failed"}`
          : !result.ok
          ? `Apply failed: ${result.error || "unknown error"}`
          : patch.summary || "Patch applied.",
        chips: summarizeStepChips(step),
        details: JSON.stringify({ patch, result }, null, 2),
        undoEnabled: result.ok && !result.rolledBack
      });
      card.querySelector(".step-card__btn--undo").addEventListener("click", async () => {
        const ok = await undoLastPatch();
        if (ok) {
          updateStepCard(card, { state: "warn", chips: [{ label: "undone", kind: "warn" }], undoEnabled: false });
          step.applied = false;
        }
      });

      history.push({
        step: index,
        summary: patch.summary,
        rationale: patch.rationale,
        done: patch.done,
        confidence: patch.confidence,
        usedBehaviors: patch.behaviors.length > 0,
        screenshotIncluded: Boolean(context.screenshot?.available),
        rolledBack: result.rolledBack,
        applyError: result.ok ? undefined : result.error,
        quality: result.quality,
        health: result.after,
        matchedCount,
        results,
        checks: patch.checks
      });

      await getCurrentPageContext();

      if (patch.done && !result.rolledBack && result.ok) {
        finalSummary = patch.summary || "Agent reported the request is satisfied.";
        break;
      }

      if (index === stepBudget) {
        finalSummary = "Reached the step limit. Ask for a refinement and the agent will continue.";
      }
    }
  }

  await chrome.storage.local.set({
    lastAgentRun: {
      url: pageContext.url,
      prompt,
      steps,
      createdAt: new Date().toISOString()
    }
  });
  await savePatchForPage(prompt, steps);

  conversationHistory.push({ role: "user", text: prompt });
  conversationHistory.push({ role: "agent", text: finalSummary, stepCount: steps.length });
  conversationHistory = conversationHistory.slice(-12);

  finalizeRunPanel(runPanel, finalSummary, finalKind);
  const totalMatches = steps.reduce((sum, step) => sum + (step.results || []).reduce((stepSum, item) => stepSum + item.count, 0), 0);
  setStatus(`${steps.length} step${steps.length === 1 ? "" : "s"} · ${totalMatches} matched · ${finalKind === "ok" ? "ready" : finalKind}`, finalKind === "fail" ? "fail" : "ok");
}

formEl.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (runState.running) return;
  const prompt = promptEl.value.trim();
  if (!prompt) return;

  promptEl.value = "";
  promptEl.style.height = "";
  addUserMessage(prompt);
  setStatus("Starting agent loop...", "active");
  runState = { running: true, abort: false };
  if (stopButton) stopButton.disabled = false;

  try {
    await applyAgentPrompt(prompt);
  } catch (error) {
    addAgentMessage(error.message, "fail");
    setStatus("Could not apply changes.", "fail");
  } finally {
    runState.running = false;
    runState.abort = false;
    if (stopButton) stopButton.disabled = true;
  }
});

resetButton.addEventListener("click", async () => {
  if (!activeTabId) await refreshActivePage();
  if (!activeTabId) return;

  await tabSend(activeTabId, { type: "RESET_UI_AGENT" });
  await clearSavedPatchForPage();
  setStatus("Local UI changes reset.", "ok");
});

settingsButton.addEventListener("click", () => {
  chrome.runtime.openOptionsPage();
});

if (undoButton) {
  undoButton.addEventListener("click", async () => {
    if (!activeTabId) await refreshActivePage();
    if (!activeTabId) return;
    await undoLastPatch();
  });
}

if (stopButton) {
  stopButton.disabled = true;
  stopButton.addEventListener("click", () => {
    if (runState.running) {
      runState.abort = true;
      setStatus("Stopping after current step...", "warn");
    }
  });
}

discoverButton.addEventListener("click", async () => {
  try {
    if (!activeTabId) await refreshActivePage();
    setStatus("Scanning page sections...", "active");
    const discovery = await discoverCurrentPage();
    if (!discovery.available) throw new Error(discovery.error);
    addAgentMessage(`Discovered ${discovery.stops.length} scroll stops across ${discovery.scrollHeight}px. The next agent run will use this broader page map.`, "info");
    setStatus("Page discovery complete.", "ok");
  } catch (error) {
    addAgentMessage(error.message, "fail");
    setStatus("Could not discover this page.", "fail");
  }
});

document.querySelectorAll("[data-prompt]").forEach((button) => {
  button.addEventListener("click", () => {
    promptEl.value = button.dataset.prompt || "";
    promptEl.focus();
    promptEl.dispatchEvent(new Event("input"));
  });
});

if (promptEl) {
  promptEl.addEventListener("input", () => {
    promptEl.style.height = "auto";
    promptEl.style.height = `${Math.min(promptEl.scrollHeight, 220)}px`;
  });
  promptEl.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      formEl.requestSubmit();
    }
  });
}

refreshActivePage().catch((error) => {
  setStatus(error.message, "fail");
});
