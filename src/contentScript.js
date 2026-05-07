const ROOT_ID = "chrome-ui-agent-root";
const STYLE_ID = "chrome-ui-agent-style";
const PATCH_ATTR = "data-ui-agent-patched";
const PREVIOUS_STYLE_ATTR = "data-ui-agent-previous-style";
const WIDGET_ATTR = "data-ui-agent-widget";
const CREATIVE_LAYER_ATTR = "data-ui-agent-creative-layer";
const PATCH_LOG_LIMIT = 32;
const STORAGE_KEY = "savedPagePatches";

const WIDGET_VARIANTS = new Set([
  "commandDock",
  "focusPanel",
  "actionRail",
  "summaryCockpit",
  "inspectorPanel",
  "inlineToolbar",
  "quickToolbar",
  "free"
]);

const ANIMATIONS = new Set(["drift", "orbit", "pulse", "shimmer", "float"]);

let cssPatches = [];
let patchLog = [];
let scriptPatchCount = 0;
let restoredPatchKey = "";
let patchSnapshots = [];

function pagePatchKey(url = location.href) {
  try {
    const parsed = new URL(url);
    return `${parsed.origin}${parsed.pathname}`;
  } catch {
    return url.split("#")[0].split("?")[0];
  }
}

function ensureRoot() {
  let root = document.getElementById(ROOT_ID);
  if (!root) {
    root = document.createElement("div");
    root.id = ROOT_ID;
    root.style.display = "none";
    document.documentElement.appendChild(root);
  }
  return root;
}

function getStyleTag() {
  ensureRoot();
  let style = document.getElementById(STYLE_ID);
  if (!style) {
    style = document.createElement("style");
    style.id = STYLE_ID;
    document.documentElement.appendChild(style);
  }
  return style;
}

function visibleText(node) {
  return (node?.innerText || node?.textContent || "").trim().replace(/\s+/g, " ");
}

function selectorFor(element) {
  if (!(element instanceof Element)) return "";
  if (element.id) return `#${CSS.escape(element.id)}`;

  const testId = element.getAttribute("data-testid") || element.getAttribute("data-test");
  if (testId) return `[data-testid="${CSS.escape(testId)}"]`;

  const aria = element.getAttribute("aria-label");
  if (aria) return `${element.tagName.toLowerCase()}[aria-label="${CSS.escape(aria)}"]`;

  const className = [...element.classList].filter(Boolean).slice(0, 2).map((item) => `.${CSS.escape(item)}`).join("");
  return `${element.tagName.toLowerCase()}${className}`;
}

function parseRgb(value) {
  if (!value) return null;
  const match = String(value).match(/rgba?\(([^)]+)\)/i);
  if (!match) return null;
  const parts = match[1].split(",").map((part) => Number(part.trim()));
  if (parts.length < 3 || parts.slice(0, 3).some((part) => Number.isNaN(part))) return null;
  return { r: parts[0], g: parts[1], b: parts[2], a: parts[3] ?? 1 };
}

function relativeLuminance({ r, g, b }) {
  const channel = (value) => {
    const v = value / 255;
    return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

function detectPageTheme() {
  const body = document.body || document.documentElement;
  const bodyStyle = window.getComputedStyle(body);
  const bg = parseRgb(bodyStyle.backgroundColor) || parseRgb(window.getComputedStyle(document.documentElement).backgroundColor);
  const fg = parseRgb(bodyStyle.color);

  let mode = "light";
  if (bg && bg.a > 0.05) {
    mode = relativeLuminance(bg) < 0.45 ? "dark" : "light";
  } else if (fg) {
    mode = relativeLuminance(fg) > 0.55 ? "dark" : "light";
  } else if (window.matchMedia?.("(prefers-color-scheme: dark)")?.matches) {
    mode = "dark";
  }

  const headingColor = window.getComputedStyle(document.querySelector("h1,h2,h3") || body).color;
  const fontFamily = bodyStyle.fontFamily || "Inter, system-ui, sans-serif";

  return {
    mode,
    background: bg ? `rgb(${bg.r}, ${bg.g}, ${bg.b})` : (mode === "dark" ? "#0b1020" : "#ffffff"),
    foreground: fg ? `rgb(${fg.r}, ${fg.g}, ${fg.b})` : (mode === "dark" ? "#e8edf5" : "#172033"),
    accent: parseRgb(headingColor) ? headingColor : (mode === "dark" ? "#7dd3fc" : "#0f766e"),
    fontFamily
  };
}

function collectPageContext() {
  const headings = [...document.querySelectorAll("h1,h2,h3")]
    .slice(0, 24)
    .map((element) => ({
      level: Number(element.tagName.slice(1)),
      selector: selectorFor(element),
      text: visibleText(element).slice(0, 160)
    }))
    .filter((item) => item.text);

  const actions = [...document.querySelectorAll("button,a,input[type='submit'],[role='button']")]
    .filter((element) => {
      const box = element.getBoundingClientRect();
      return box.width > 0 && box.height > 0;
    })
    .slice(0, 40)
    .map((element) => {
      const box = element.getBoundingClientRect();
      return {
        selector: selectorFor(element),
        tag: element.tagName.toLowerCase(),
        text: (visibleText(element) || element.getAttribute("aria-label") || element.value || "").slice(0, 120),
        viewport: box.top >= 0 && box.top <= window.innerHeight
      };
    })
    .filter((item) => item.text);

  const forms = [...document.querySelectorAll("form")]
    .slice(0, 12)
    .map((form) => ({
      selector: selectorFor(form),
      fields: [...form.querySelectorAll("input,textarea,select")]
        .slice(0, 16)
        .map((field) => ({
          selector: selectorFor(field),
          label: field.getAttribute("aria-label") || field.getAttribute("placeholder") || field.name || field.id || field.type
        }))
    }));

  const landmarks = [...document.querySelectorAll("main,nav,aside,header,footer,[role='main'],[role='navigation'],[role='search'],[role='complementary']")]
    .slice(0, 24)
    .map((element) => ({
      selector: selectorFor(element),
      tag: element.tagName.toLowerCase(),
      role: element.getAttribute("role") || "",
      text: visibleText(element).slice(0, 180)
    }))
    .filter((item) => item.text);

  const sections = [...document.querySelectorAll("section,article,[class*='section' i],[class*='card' i],[class*='panel' i]")]
    .filter((element) => {
      const box = element.getBoundingClientRect();
      return box.width > 80 && box.height > 40;
    })
    .slice(0, 40)
    .map((element) => {
      const box = element.getBoundingClientRect();
      return {
        selector: selectorFor(element),
        tag: element.tagName.toLowerCase(),
        top: Math.round(box.top + window.scrollY),
        size: `${Math.round(box.width)}x${Math.round(box.height)}`,
        text: visibleText(element).slice(0, 220)
      };
    })
    .filter((item) => item.text);

  const tables = [...document.querySelectorAll("table,[role='table'],[role='grid']")]
    .slice(0, 10)
    .map((element) => ({
      selector: selectorFor(element),
      text: visibleText(element).slice(0, 220)
    }))
    .filter((item) => item.text);

  const lists = [...document.querySelectorAll("ul,ol,[role='list'],[class*='list' i]")]
    .filter((element) => element.children.length >= 3)
    .slice(0, 18)
    .map((element) => ({
      selector: selectorFor(element),
      itemCount: element.children.length,
      text: visibleText(element).slice(0, 180)
    }))
    .filter((item) => item.text);

  const viewportElements = [...document.elementFromPoint(window.innerWidth / 2, window.innerHeight / 2)?.parentElement?.children || []]
    .slice(0, 16)
    .map((element) => ({
      selector: selectorFor(element),
      tag: element.tagName.toLowerCase(),
      text: visibleText(element).slice(0, 100)
    }));

  const bodyTextLength = visibleText(document.body || document.documentElement).length;

  return {
    title: document.title,
    url: location.href,
    viewport: {
      width: window.innerWidth,
      height: window.innerHeight
    },
    selection: String(window.getSelection?.() || "").slice(0, 1000),
    theme: detectPageTheme(),
    documentStats: {
      bodyTextLength,
      elementCount: document.querySelectorAll("*").length,
      visibleActionCount: actions.length,
      headingCount: headings.length,
      scrollHeight: document.documentElement.scrollHeight,
      currentScrollY: Math.round(window.scrollY)
    },
    headings,
    actions,
    forms,
    landmarks,
    sections,
    tables,
    lists,
    viewportElements,
    patchState: {
      cssPatchCount: cssPatches.length,
      scriptPatchCount,
      patchedElementCount: document.querySelectorAll(`[${PATCH_ATTR}]`).length,
      widgetCount: document.querySelectorAll(`[${WIDGET_ATTR}]`).length,
      creativeLayerCount: document.querySelectorAll(`[${CREATIVE_LAYER_ATTR}]`).length,
      recentResults: patchLog.slice(-6)
    }
  };
}

function htmlPreview(element, limit = 900) {
  if (!(element instanceof Element)) return "";
  const clone = element.cloneNode(true);
  clone.querySelectorAll("script,style,svg,path,noscript,iframe,canvas").forEach((node) => node.remove());
  clone.querySelectorAll("*").forEach((node) => {
    [...node.attributes].forEach((attribute) => {
      const keep = ["id", "class", "role", "aria-label", "href", "type", "name", "placeholder", "data-testid", "data-test"].includes(attribute.name);
      if (!keep) node.removeAttribute(attribute.name);
    });
  });
  return clone.outerHTML.replace(/\s+/g, " ").slice(0, limit);
}

function computedStyleFor(element) {
  const style = window.getComputedStyle(element);
  return {
    display: style.display,
    position: style.position,
    gridTemplateColumns: style.gridTemplateColumns,
    flexDirection: style.flexDirection,
    gap: style.gap,
    width: style.width,
    height: style.height,
    padding: style.padding,
    margin: style.margin,
    color: style.color,
    backgroundColor: style.backgroundColor,
    fontSize: style.fontSize,
    fontWeight: style.fontWeight,
    lineHeight: style.lineHeight,
    overflow: style.overflow,
    borderRadius: style.borderRadius
  };
}

function stylesheetContext() {
  const linked = [...document.querySelectorAll("link[rel='stylesheet']")]
    .slice(0, 20)
    .map((link) => ({
      href: link.href,
      media: link.media || "all"
    }));

  const inline = [...document.querySelectorAll("style")]
    .slice(0, 8)
    .map((style) => style.textContent.replace(/\s+/g, " ").slice(0, 1200));

  const readableRules = [];
  [...document.styleSheets].slice(0, 12).forEach((sheet) => {
    try {
      [...sheet.cssRules].slice(0, 24).forEach((rule) => {
        if (rule.selectorText && /body|main|nav|header|aside|section|article|button|card|dashboard|container/i.test(rule.selectorText)) {
          readableRules.push(rule.cssText.slice(0, 500));
        }
      });
    } catch {
      readableRules.push(`/* cross-origin stylesheet unavailable: ${sheet.href || "inline"} */`);
    }
  });

  return {
    linked,
    inline,
    readableRules: readableRules.slice(0, 80)
  };
}

function clonePageForAgent() {
  const importantSelectors = [
    "main",
    "[role='main']",
    "nav",
    "aside",
    "header",
    "section",
    "article",
    "form",
    "table",
    "[role='grid']",
    "[class*='dashboard' i]",
    "[class*='content' i]",
    "[class*='layout' i]",
    "[class*='container' i]"
  ];

  const regions = [...document.querySelectorAll(importantSelectors.join(","))]
    .filter((element) => {
      const box = element.getBoundingClientRect();
      return box.width > 80 && box.height > 30;
    })
    .slice(0, 42)
    .map((element) => {
      const box = element.getBoundingClientRect();
      return {
        selector: selectorFor(element),
        tag: element.tagName.toLowerCase(),
        role: element.getAttribute("role") || "",
        className: element.className ? String(element.className).slice(0, 180) : "",
        text: visibleText(element).slice(0, 450),
        html: htmlPreview(element),
        box: {
          x: Math.round(box.left + window.scrollX),
          y: Math.round(box.top + window.scrollY),
          width: Math.round(box.width),
          height: Math.round(box.height)
        },
        computed: computedStyleFor(element)
      };
    });

  const root = document.querySelector("main,[role='main'],#app,#root,body");

  return {
    url: location.href,
    title: document.title,
    doctype: document.doctype?.name || "html",
    rootPreview: htmlPreview(root || document.body, 2400),
    regions,
    stylesheets: stylesheetContext(),
    cssVariables: [...document.styleSheets].length,
    note: "This is a browser-rendered clone/context, not server source code or original framework components."
  };
}

function pageHealth() {
  const bodyTextLength = visibleText(document.body || document.documentElement).length;
  const visibleElements = [...document.querySelectorAll("body *")]
    .filter((element) => {
      if (element.hasAttribute(WIDGET_ATTR)) return false;
      const style = window.getComputedStyle(element);
      const box = element.getBoundingClientRect();
      return style.visibility !== "hidden" && style.display !== "none" && Number(style.opacity) !== 0 && box.width > 0 && box.height > 0 && box.bottom >= 0 && box.top <= window.innerHeight;
    })
    .slice(0, 100);

  const widgetCount = document.querySelectorAll(`[${WIDGET_ATTR}]`).length;
  const creativeLayerCount = document.querySelectorAll(`[${CREATIVE_LAYER_ATTR}]`).length;

  const visibleCreativeLayerCount = [...document.querySelectorAll(`[${CREATIVE_LAYER_ATTR}]`)].filter((element) => {
    const root = element.shadowRoot;
    const layer = root?.querySelector(".ui-agent-layer,.ui-agent-freeform-layer");
    if (!layer) return false;
    return [...layer.querySelectorAll("*")].some((child) => {
      const box = child.getBoundingClientRect();
      const style = window.getComputedStyle(child);
      return style.display !== "none" && style.visibility !== "hidden" && Number(style.opacity) !== 0 && box.width > 0 && box.height > 0;
    });
  }).length;

  const visibleWidgetCount = [...document.querySelectorAll(`[${WIDGET_ATTR}]`)].filter((element) => {
    const box = element.getBoundingClientRect();
    return box.width > 0 && box.height > 0 && box.bottom >= 0 && box.top <= window.innerHeight && box.right >= 0 && box.left <= window.innerWidth;
  }).length;

  const offscreenWidgetCount = [...document.querySelectorAll(`[${WIDGET_ATTR}]`)].filter((element) => {
    const box = element.getBoundingClientRect();
    return box.left < -1 || box.top < -1 || box.right > window.innerWidth + 1 || box.bottom > window.innerHeight + 1;
  }).length;

  const actionCount = [...document.querySelectorAll("button,a,input[type='submit'],[role='button']")]
    .filter((element) => {
      const box = element.getBoundingClientRect();
      return box.width > 0 && box.height > 0;
    }).length;

  return {
    bodyTextLength,
    visibleElementCount: visibleElements.length,
    actionCount,
    widgetCount,
    visibleWidgetCount,
    creativeLayerCount,
    visibleCreativeLayerCount,
    offscreenWidgetCount,
    scrollHeight: document.documentElement.scrollHeight,
    viewport: `${window.innerWidth}x${window.innerHeight}`,
    theme: detectPageTheme().mode
  };
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function visibleViewportSummary(label) {
  const visibleElements = [...document.querySelectorAll("h1,h2,h3,button,a,input,textarea,select,section,article,main,aside,nav")]
    .filter((element) => {
      const box = element.getBoundingClientRect();
      return box.width > 0 && box.height > 0 && box.bottom >= 0 && box.top <= window.innerHeight;
    })
    .slice(0, 28)
    .map((element) => ({
      selector: selectorFor(element),
      tag: element.tagName.toLowerCase(),
      text: (visibleText(element) || element.getAttribute("aria-label") || element.getAttribute("placeholder") || "").slice(0, 140)
    }))
    .filter((item) => item.text);

  return {
    label,
    scrollY: Math.round(window.scrollY),
    visibleElements
  };
}

async function discoverPage() {
  const originalX = window.scrollX;
  const originalY = window.scrollY;
  const maxY = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
  const stops = [...new Set([0, maxY * 0.25, maxY * 0.5, maxY * 0.75, maxY].map((value) => Math.round(value)))];
  const scan = [];

  for (const y of stops) {
    window.scrollTo(originalX, y);
    await sleep(120);
    scan.push(visibleViewportSummary(y === 0 ? "top" : y === maxY ? "bottom" : `${Math.round((y / Math.max(1, maxY)) * 100)}%`));
  }

  window.scrollTo(originalX, originalY);
  return {
    scrollHeight: document.documentElement.scrollHeight,
    viewportHeight: window.innerHeight,
    stops: scan
  };
}

function applyCss(css, mode = "append") {
  if (!css) return;

  if (mode === "replace") {
    cssPatches = [css];
  } else {
    cssPatches.push(css);
  }

  getStyleTag().textContent = cssPatches.join("\n\n");
}

function snapshotPatchState() {
  return {
    cssPatches: [...cssPatches],
    patchLog: [...patchLog],
    scriptPatchCount,
    patched: [...document.querySelectorAll(`[${PATCH_ATTR}]`)].map((element) => ({
      element,
      style: element.getAttribute("style"),
      text: element.hasAttribute(WIDGET_ATTR) ? null : element.textContent,
      html: element.hasAttribute(WIDGET_ATTR) ? null : element.innerHTML
    }))
  };
}

function restorePatchSnapshot(snapshot) {
  document.querySelectorAll(`[${WIDGET_ATTR}]`).forEach((element) => {
    if (!snapshot.patched.some((item) => item.element === element)) element.remove();
  });
  document.querySelectorAll(`[${CREATIVE_LAYER_ATTR}]`).forEach((element) => {
    if (!snapshot.patched.some((item) => item.element === element)) element.remove();
  });

  document.querySelectorAll(`[${PATCH_ATTR}]`).forEach((element) => {
    if (!snapshot.patched.some((item) => item.element === element)) {
      const previousStyle = element.getAttribute(PREVIOUS_STYLE_ATTR);
      if (previousStyle) element.setAttribute("style", previousStyle);
      else element.removeAttribute("style");
      element.removeAttribute(PATCH_ATTR);
      element.removeAttribute(PREVIOUS_STYLE_ATTR);
    }
  });

  snapshot.patched.forEach((item) => {
    if (!item.element.isConnected) return;
    if (item.style) item.element.setAttribute("style", item.style);
    else item.element.removeAttribute("style");
    if (item.html !== null) item.element.innerHTML = item.html;
    else if (item.text !== null) item.element.textContent = item.text;
    item.element.setAttribute(PATCH_ATTR, "true");
  });

  cssPatches = [...snapshot.cssPatches];
  patchLog = [...snapshot.patchLog];
  scriptPatchCount = snapshot.scriptPatchCount;
  getStyleTag().textContent = cssPatches.join("\n\n");
}

function findTargets(selector) {
  if (!selector) return [];
  try {
    return [...document.querySelectorAll(selector)];
  } catch {
    return [];
  }
}

function isDangerousSelector(selector = "") {
  const normalized = selector.trim().toLowerCase();
  return ["html", "body", ":root", "*", "main", "#root", "#app", "[role='main']"].includes(normalized);
}

function isEditableRegionSelector(selector = "") {
  if (!selector || isDangerousSelector(selector)) return false;
  return findTargets(selector).length > 0;
}

const UNSAFE_CSS = /@import|javascript:|expression\s*\(|<\/style|<script/i;

function validatePatch(patch = {}) {
  const errors = [];
  const operations = Array.isArray(patch.operations) ? patch.operations : [];
  const allowedActions = new Set(["hide", "remove", "rename", "emphasize", "compact", "moveToTop", "insertWidget", "createCreativeLayer", "createFreeformLayer", "replaceRegion", "appendToRegion", "restyleRegion"]);

  if (typeof patch.css === "string" && /display\s*:\s*none\s*!important[^}]*}\s*$/i.test(patch.css) && /(body|html|main|#root|#app)\s*\{/i.test(patch.css)) {
    errors.push("CSS appears to hide a top-level page container.");
  }

  operations.forEach((operation, index) => {
    if (!allowedActions.has(operation.action)) {
      errors.push(`Operation ${index + 1} uses unsupported action "${operation.action}".`);
    }

    if (operation.action !== "insertWidget" && isDangerousSelector(operation.selector) && ["hide", "remove", "rename"].includes(operation.action)) {
      errors.push(`Operation ${index + 1} targets a top-level container too broadly.`);
    }

    if (operation.action === "insertWidget") {
      const text = visibleText({ textContent: operation.html || "" });
      const hasCss = typeof operation.css === "string" && operation.css.trim().length > 0;
      if (text.length < 4 && !hasCss) {
        errors.push(`Widget operation ${index + 1} is too empty to be useful.`);
      }
      if (hasCss && UNSAFE_CSS.test(operation.css)) {
        errors.push(`Widget operation ${index + 1} contains unsafe CSS.`);
      }
    }

    if (operation.action === "createCreativeLayer" && visibleText({ textContent: operation.html || "" }).length < 1) {
      errors.push(`Creative layer operation ${index + 1} is empty.`);
    }

    if (operation.action === "createCreativeLayer" && typeof operation.css === "string" && /position\s*:\s*(static|relative)/i.test(operation.css)) {
      errors.push(`Creative layer operation ${index + 1} must remain viewport-contained.`);
    }

    if (operation.action === "createFreeformLayer" && visibleText({ textContent: operation.html || "" }).length < 1) {
      errors.push(`Freeform layer operation ${index + 1} is empty.`);
    }

    if (operation.action === "createFreeformLayer" && typeof operation.css === "string" && UNSAFE_CSS.test(operation.css)) {
      errors.push(`Freeform layer operation ${index + 1} contains unsafe CSS.`);
    }

    if (["replaceRegion", "appendToRegion", "restyleRegion"].includes(operation.action) && !isEditableRegionSelector(operation.selector)) {
      errors.push(`Region operation ${index + 1} needs a specific editable selector.`);
    }

    if (["replaceRegion", "appendToRegion"].includes(operation.action) && visibleText({ textContent: operation.html || "" }).length < 12) {
      errors.push(`Region operation ${index + 1} replacement HTML is too empty.`);
    }
  });

  return {
    ok: errors.length === 0,
    errors
  };
}

function sanitizeHtml(html) {
  const template = document.createElement("template");
  template.innerHTML = html || "";
  template.content.querySelectorAll("script,iframe,object,embed,link,meta").forEach((node) => node.remove());
  template.content.querySelectorAll("*").forEach((node) => {
    [...node.attributes].forEach((attribute) => {
      const name = attribute.name.toLowerCase();
      const value = attribute.value.trim().toLowerCase();
      if (name.startsWith("on") || value.startsWith("javascript:")) {
        node.removeAttribute(attribute.name);
      }
    });
  });
  return template.content;
}

const VARIANT_GEOMETRY = {
  commandDock: { width: "min(820px, calc(100vw - 32px))", maxHeight: "min(280px, calc(100vh - 32px))" },
  focusPanel: { width: "min(380px, calc(100vw - 32px))", maxHeight: "min(560px, calc(100vh - 32px))" },
  actionRail: { width: "min(296px, calc(100vw - 32px))", maxHeight: "min(580px, calc(100vh - 48px))" },
  summaryCockpit: { width: "min(540px, calc(100vw - 32px))", maxHeight: "min(560px, calc(100vh - 48px))" },
  inspectorPanel: { width: "min(420px, calc(100vw - 32px))", maxHeight: "min(640px, calc(100vh - 32px))" },
  inlineToolbar: { width: "min(640px, calc(100vw - 32px))", maxHeight: "min(72px, calc(100vh - 32px))" },
  quickToolbar: { width: "min(220px, calc(100vw - 32px))", maxHeight: "min(56px, calc(100vh - 32px))" }
};

const SAFE_LENGTH = /^-?\d+(\.\d+)?(px|vw|vh|svw|svh|dvw|dvh|%|em|rem|ch|fr)?$|^calc\([^)]+\)$|^min\([^)]+\)$|^max\([^)]+\)$|^clamp\([^)]+\)$/i;

function safeLength(value) {
  if (value === null || value === undefined) return null;
  const s = String(value).trim();
  if (!s) return null;
  if (s === "auto") return "auto";
  if (SAFE_LENGTH.test(s)) return s;
  if (/^-?\d+(\.\d+)?$/.test(s)) return `${s}px`;
  return null;
}

function safeTransform(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 160) return null;
  if (/[<>;{}]/.test(trimmed)) return null;
  if (/url\s*\(|expression\s*\(|javascript:/i.test(trimmed)) return null;
  return trimmed;
}

function parseAnchor(anchor) {
  if (!anchor || typeof anchor !== "object") return null;
  const out = {};
  const position = anchor.position === "absolute" ? "absolute" : "fixed";
  out.position = position;

  ["top", "right", "bottom", "left", "width", "height", "min-width", "max-width", "min-height", "max-height"].forEach((key) => {
    const camel = key.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
    const v = safeLength(anchor[camel] ?? anchor[key]);
    if (v) out[key] = v;
  });

  if (anchor.transform) {
    const t = safeTransform(anchor.transform);
    if (t) out.transform = t;
  }

  if (anchor.zIndex !== undefined) {
    const z = Math.max(1, Math.min(2147483646, Number(anchor.zIndex) || 2147483646));
    out["z-index"] = String(z);
  }

  return Object.keys(out).length > 1 ? out : null;
}

function applyVariantGeometry(widget, variant, position) {
  const geometry = VARIANT_GEOMETRY[variant];
  if (!geometry) return;

  widget.style.position = "fixed";
  widget.style.width = geometry.width;
  widget.style.maxHeight = geometry.maxHeight;
  widget.style.height = "auto";

  if (variant === "actionRail") {
    widget.style.right = "16px";
    widget.style.top = "50%";
    widget.style.transform = "translateY(-50%)";
    return;
  }
  if (variant === "focusPanel") {
    widget.style.right = "20px";
    widget.style.top = "84px";
    return;
  }
  if (variant === "inspectorPanel") {
    widget.style.left = "20px";
    widget.style.top = "84px";
    return;
  }
  if (variant === "summaryCockpit") {
    widget.style.left = "50%";
    widget.style.top = "20px";
    widget.style.transform = "translateX(-50%)";
    return;
  }
  if (variant === "inlineToolbar") {
    widget.style.left = "50%";
    widget.style.top = "12px";
    widget.style.transform = "translateX(-50%)";
    return;
  }
  if (variant === "quickToolbar") {
    widget.style.right = "16px";
    widget.style.bottom = "16px";
    return;
  }

  if (position === "fixedTop") {
    widget.style.left = "50%";
    widget.style.top = "16px";
    widget.style.transform = "translateX(-50%)";
    return;
  }

  widget.style.left = "50%";
  widget.style.bottom = "16px";
  widget.style.transform = "translateX(-50%)";
}

function clampWidgetIntoViewport(widget) {
  const rect = widget.getBoundingClientRect();
  const margin = 4;
  let needsClamp = false;

  if (rect.right > window.innerWidth - margin) {
    widget.style.left = `${Math.max(8, window.innerWidth - rect.width - 8)}px`;
    widget.style.right = "auto";
    needsClamp = true;
  }
  if (rect.left < margin) {
    widget.style.left = "8px";
    widget.style.right = "auto";
    needsClamp = true;
  }
  if (rect.bottom > window.innerHeight - margin) {
    widget.style.top = `${Math.max(8, window.innerHeight - rect.height - 8)}px`;
    widget.style.bottom = "auto";
    needsClamp = true;
  }
  if (rect.top < margin) {
    widget.style.top = "8px";
    widget.style.bottom = "auto";
    needsClamp = true;
  }

  if (needsClamp && widget.style.transform && /translate/i.test(widget.style.transform)) {
    widget.style.transform = widget.style.transform.replace(/translate[XY]?\([^)]*\)/gi, "").trim();
  }
}

function applyWidgetGeometry(widget, operation) {
  const variant = WIDGET_VARIANTS.has(operation.widgetVariant) ? operation.widgetVariant : null;
  const anchor = parseAnchor(operation.anchor);
  const position = operation.position === "fixedTop" ? "fixedTop" : "fixedBottom";

  widget.style.cssText = "";
  widget.style.boxSizing = "border-box";
  widget.style.contain = "layout style paint";
  widget.style.pointerEvents = "auto";
  widget.style.maxWidth = "calc(100vw - 16px)";
  widget.style.maxHeight = "calc(100vh - 16px)";
  widget.style.zIndex = "2147483646";
  widget.style.margin = "0";

  if (anchor) {
    Object.entries(anchor).forEach(([key, value]) => widget.style.setProperty(key, value));
  } else if (variant && variant !== "free") {
    applyVariantGeometry(widget, variant, position);
  } else {
    widget.style.position = "fixed";
    widget.style.left = "50%";
    widget.style.bottom = "16px";
    widget.style.transform = "translateX(-50%)";
    widget.style.width = "min(720px, calc(100vw - 32px))";
  }

  requestAnimationFrame(() => clampWidgetIntoViewport(widget));
}

function widgetTokens(theme) {
  const isDark = theme?.mode === "dark";
  return isDark
    ? {
        surface: "rgba(17, 22, 36, 0.94)",
        surfaceMuted: "rgba(28, 35, 53, 0.78)",
        surfaceSoft: "rgba(45, 55, 78, 0.55)",
        border: "rgba(148, 163, 184, 0.20)",
        borderStrong: "rgba(148, 163, 184, 0.34)",
        text: "#e8edf5",
        textMuted: "#9aa6bf",
        textDim: "#6c7891",
        accent: theme?.accent || "#7dd3fc",
        accentInk: "#0b1020",
        accentSoft: "rgba(125, 211, 252, 0.16)",
        shadow: "0 18px 60px rgba(0, 0, 0, 0.55), 0 2px 4px rgba(0, 0, 0, 0.35)",
        primaryBg: theme?.accent || "#7dd3fc",
        primaryFg: "#0b1020",
        secondaryBg: "rgba(255, 255, 255, 0.06)",
        secondaryFg: "#e8edf5"
      }
    : {
        surface: "rgba(255, 255, 255, 0.97)",
        surfaceMuted: "rgba(248, 250, 252, 0.92)",
        surfaceSoft: "rgba(241, 245, 249, 0.92)",
        border: "rgba(15, 23, 42, 0.10)",
        borderStrong: "rgba(15, 23, 42, 0.18)",
        text: "#0f172a",
        textMuted: "#475569",
        textDim: "#64748b",
        accent: theme?.accent || "#0f766e",
        accentInk: "#ffffff",
        accentSoft: "rgba(15, 118, 110, 0.10)",
        shadow: "0 28px 60px rgba(15, 23, 42, 0.18), 0 2px 6px rgba(15, 23, 42, 0.08)",
        primaryBg: theme?.accent || "#0f766e",
        primaryFg: "#ffffff",
        secondaryBg: "rgba(15, 23, 42, 0.06)",
        secondaryFg: "#0f172a"
      };
}

function widgetTokenCss(theme) {
  const tokens = widgetTokens(theme);
  const fontFamily = theme?.fontFamily || 'Inter, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
  return `
    :host {
      all: initial;
      font-family: ${fontFamily};
      color: ${tokens.text};
      font-size: 13px;
      line-height: 1.45;
      box-sizing: border-box;
      --uia-page-font: ${fontFamily};
      --uia-surface: ${tokens.surface};
      --uia-surface-muted: ${tokens.surfaceMuted};
      --uia-surface-soft: ${tokens.surfaceSoft};
      --uia-border: ${tokens.border};
      --uia-border-strong: ${tokens.borderStrong};
      --uia-text: ${tokens.text};
      --uia-text-muted: ${tokens.textMuted};
      --uia-text-dim: ${tokens.textDim};
      --uia-accent: ${tokens.accent};
      --uia-accent-ink: ${tokens.accentInk};
      --uia-accent-soft: ${tokens.accentSoft};
      --uia-primary-bg: ${tokens.primaryBg};
      --uia-primary-fg: ${tokens.primaryFg};
      --uia-secondary-bg: ${tokens.secondaryBg};
      --uia-secondary-fg: ${tokens.secondaryFg};
      --uia-shadow: ${tokens.shadow};
    }
    *, *::before, *::after { box-sizing: border-box; }
    button { font: inherit; cursor: pointer; }
  `;
}

function widgetChromeCss() {
  return `
    .uia-chrome {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 6px 8px;
      cursor: grab;
      user-select: none;
      border-bottom: 1px solid var(--uia-border);
      background: var(--uia-surface-muted);
      color: var(--uia-text-muted);
      font: 600 11px/1 var(--uia-page-font);
    }
    .uia-chrome:active { cursor: grabbing; }
    .uia-chrome__handle {
      display: inline-grid;
      grid-template-columns: repeat(2, 3px);
      gap: 3px;
      padding: 4px;
      opacity: 0.55;
    }
    .uia-chrome__handle span { width: 3px; height: 3px; background: currentColor; border-radius: 999px; }
    .uia-chrome__label { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .uia-chrome__btn {
      width: 22px; height: 22px;
      border-radius: 6px;
      border: 1px solid transparent;
      background: transparent;
      color: inherit;
      cursor: pointer;
      display: inline-grid; place-items: center;
      font: inherit; font-size: 12px; line-height: 1; padding: 0;
    }
    .uia-chrome__btn:hover { background: var(--uia-secondary-bg); border-color: var(--uia-border); }
  `;
}

function widgetPresetCss() {
  return `
    .ui-agent-widget-shell {
      position: relative;
      width: 100%;
      max-height: inherit;
      overflow: hidden;
      display: flex;
      flex-direction: column;
      gap: 10px;
      padding: 14px 16px;
      border: 1px solid var(--uia-border);
      border-radius: 14px;
      background: var(--uia-surface);
      box-shadow: var(--uia-shadow);
      backdrop-filter: blur(22px) saturate(140%);
      -webkit-backdrop-filter: blur(22px) saturate(140%);
      color: var(--uia-text);
      animation: uiaWidgetIn 280ms cubic-bezier(0.2, 0.8, 0.25, 1);
    }
    @keyframes uiaWidgetIn {
      from { opacity: 0; transform: translateY(6px) scale(0.985); }
      to   { opacity: 1; transform: translateY(0) scale(1); }
    }
    .ui-agent-widget-shell.collapsed { max-height: 44px; }
    .ui-agent-widget-shell.collapsed .ui-agent-widget__body,
    .ui-agent-widget-shell.collapsed .ui-agent-widget__grid,
    .ui-agent-widget-shell.collapsed .ui-agent-widget__actions { display: none !important; }

    .ui-agent-widget__scroll { overflow: auto; scrollbar-width: thin; display: flex; flex-direction: column; gap: 10px; min-height: 0; }
    .ui-agent-widget__label {
      display: inline-flex; align-items: center; gap: 6px; align-self: flex-start;
      color: var(--uia-accent); background: var(--uia-accent-soft);
      border-radius: 999px; padding: 3px 9px;
      font-size: 10.5px; font-weight: 700; letter-spacing: 0.04em; line-height: 1.2; text-transform: uppercase;
    }
    .ui-agent-widget__title { color: var(--uia-text); font-size: 15.5px; font-weight: 720; line-height: 1.25; letter-spacing: -0.01em; overflow-wrap: anywhere; }
    .ui-agent-widget__subtitle { color: var(--uia-text-dim); font-size: 12px; line-height: 1.4; margin: 0; }
    .ui-agent-widget__body, p { color: var(--uia-text-muted); font-size: 12.5px; line-height: 1.5; margin: 0; overflow-wrap: anywhere; }
    .ui-agent-widget__grid {
      display: grid; grid-template-columns: repeat(auto-fit, minmax(120px, 1fr)); gap: 8px; min-width: 0;
    }
    .ui-agent-widget__grid > *, .ui-agent-widget__item {
      min-width: 0; border: 1px solid var(--uia-border); border-radius: 10px;
      background: var(--uia-surface-soft); color: var(--uia-text);
      font-size: 12px; line-height: 1.35; padding: 9px 10px; overflow-wrap: anywhere;
      display: flex; flex-direction: column; gap: 3px;
    }
    .ui-agent-widget__item-label { color: var(--uia-text-dim); font-size: 10.5px; letter-spacing: 0.04em; text-transform: uppercase; font-weight: 600; }
    .ui-agent-widget__item-value { color: var(--uia-text); font-size: 13px; font-weight: 650; }
    .ui-agent-widget__list { display: flex; flex-direction: column; gap: 4px; margin: 0; padding: 0; list-style: none; }
    .ui-agent-widget__list li {
      display: flex; align-items: center; gap: 8px; padding: 7px 9px; border-radius: 8px;
      background: var(--uia-surface-soft); border: 1px solid transparent; color: var(--uia-text);
      font-size: 12.5px; transition: background 120ms ease, border-color 120ms ease;
    }
    .ui-agent-widget__list li:hover { background: var(--uia-accent-soft); border-color: var(--uia-border); }
    .ui-agent-widget__divider { height: 1px; width: 100%; background: var(--uia-border); margin: 2px 0; }
    .ui-agent-widget__actions { display: flex; flex-wrap: wrap; gap: 7px; min-width: 0; }
    .ui-agent-widget__row { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
    .ui-agent-widget__pill {
      display: inline-flex; align-items: center; gap: 5px; padding: 3px 8px; border-radius: 999px;
      background: var(--uia-accent-soft); color: var(--uia-accent); font-size: 11px; font-weight: 650;
    }
    .ui-agent-widget__kbd, kbd {
      display: inline-flex; align-items: center; gap: 2px; min-width: 18px;
      padding: 2px 6px; border-radius: 5px; border: 1px solid var(--uia-border);
      background: var(--uia-surface-soft); color: var(--uia-text-muted);
      font: 600 10.5px/1 "JetBrains Mono", ui-monospace, "SF Mono", Menlo, monospace;
    }
    button, a.ui-agent-widget__button, .ui-agent-widget__btn {
      appearance: none; border: 1px solid transparent; border-radius: 9px;
      background: var(--uia-primary-bg); color: var(--uia-primary-fg);
      cursor: pointer; display: inline-flex; align-items: center; justify-content: center; gap: 6px;
      min-height: 32px; max-width: 100%; padding: 7px 12px;
      font: inherit; font-size: 12.5px; font-weight: 650; line-height: 1;
      text-decoration: none; white-space: normal; overflow-wrap: anywhere;
      transition: transform 120ms ease, box-shadow 160ms ease, background 140ms ease, color 140ms ease;
    }
    button:hover { transform: translateY(-1px); box-shadow: 0 8px 22px rgba(15, 23, 42, 0.18); }
    button:active { transform: translateY(0); }
    button:focus-visible { outline: 2px solid var(--uia-accent); outline-offset: 2px; }
    button.secondary, .ui-agent-widget__btn--secondary { background: var(--uia-secondary-bg); color: var(--uia-secondary-fg); border-color: var(--uia-border); }
    button.ghost, .ui-agent-widget__btn--ghost { background: transparent; color: var(--uia-text); border-color: var(--uia-border); }
    input, textarea, select {
      width: 100%; border: 1px solid var(--uia-border); border-radius: 8px;
      background: var(--uia-surface-soft); color: var(--uia-text);
      font: inherit; font-size: 12.5px; padding: 7px 9px; outline: none;
      transition: border-color 120ms ease, box-shadow 120ms ease;
    }
    input:focus, textarea:focus, select:focus { border-color: var(--uia-accent); box-shadow: 0 0 0 3px var(--uia-accent-soft); }
  `;
}

function buildChromeBar(label) {
  const safeLabel = String(label || "").replace(/[<>]/g, "").slice(0, 80);
  return `
    <header class="uia-chrome" data-uia-handle="true">
      <span class="uia-chrome__handle" aria-hidden="true">
        <span></span><span></span><span></span><span></span><span></span><span></span>
      </span>
      <span class="uia-chrome__label">${safeLabel || "Widget"}</span>
      <button type="button" class="uia-chrome__btn" data-uia-action="collapse" aria-label="Collapse widget">–</button>
      <button type="button" class="uia-chrome__btn" data-uia-action="dismiss" aria-label="Dismiss widget">×</button>
    </header>
  `;
}

function bindWidgetInteractions(widget, shadow) {
  const dragHandle = shadow.querySelector('[data-uia-handle="true"]');

  shadow.querySelectorAll("[data-uia-action]").forEach((element) => {
    element.addEventListener("click", (event) => {
      const action = element.getAttribute("data-uia-action");
      const target = element.getAttribute("data-uia-target") || "";
      const href = element.getAttribute("data-uia-href") || "";

      if (action === "dismiss") {
        event.stopPropagation();
        widget.style.transition = "opacity 180ms ease";
        widget.style.opacity = "0";
        setTimeout(() => widget.remove(), 200);
        return;
      }

      if (action === "collapse") {
        event.stopPropagation();
        const collapsed = widget.dataset.uiaCollapsed === "true";
        widget.dataset.uiaCollapsed = collapsed ? "false" : "true";
        const presetShell = shadow.querySelector(".ui-agent-widget-shell");
        if (presetShell) presetShell.classList.toggle("collapsed", !collapsed);
        return;
      }

      if (action === "toggle" && target) {
        event.stopPropagation();
        shadow.querySelectorAll(target).forEach((node) => {
          node.toggleAttribute("hidden");
          node.classList.toggle("uia-hidden");
        });
        element.dataset.uiaState = element.dataset.uiaState === "on" ? "off" : "on";
        return;
      }

      if (action === "swap" && target) {
        event.stopPropagation();
        const groupSelector = element.getAttribute("data-uia-group");
        if (groupSelector) {
          shadow.querySelectorAll(groupSelector).forEach((node) => node.setAttribute("hidden", ""));
        }
        shadow.querySelectorAll(target).forEach((node) => node.removeAttribute("hidden"));
        if (groupSelector) {
          const buttonGroup = element.getAttribute("data-uia-buttons");
          if (buttonGroup) {
            shadow.querySelectorAll(buttonGroup).forEach((btn) => btn.removeAttribute("data-uia-active"));
          }
          element.setAttribute("data-uia-active", "true");
        }
        return;
      }

      if (action === "page-click" && target) {
        event.stopPropagation();
        const pageEl = document.querySelector(target);
        pageEl?.click();
        return;
      }

      if (action === "page-scroll" && target) {
        event.stopPropagation();
        const pageEl = document.querySelector(target);
        pageEl?.scrollIntoView({ behavior: "smooth", block: "center" });
        return;
      }

      if (action === "page-focus" && target) {
        event.stopPropagation();
        const pageEl = document.querySelector(target);
        if (pageEl instanceof HTMLElement) pageEl.focus();
        return;
      }

      if (action === "page-hide" && target) {
        event.stopPropagation();
        document.querySelectorAll(target).forEach((node) => {
          node.style.display = "none";
        });
        return;
      }

      if (action === "open" && href && /^https?:\/\//i.test(href)) {
        event.stopPropagation();
        window.open(href, "_blank", "noopener");
        return;
      }
    });
  });

  if (!dragHandle) return;

  let dragging = false;
  let startX = 0;
  let startY = 0;
  let originLeft = 0;
  let originTop = 0;

  dragHandle.addEventListener("pointerdown", (event) => {
    if (event.target.closest("button")) return;
    dragging = true;
    dragHandle.setPointerCapture(event.pointerId);
    const rect = widget.getBoundingClientRect();
    originLeft = rect.left;
    originTop = rect.top;
    startX = event.clientX;
    startY = event.clientY;
    widget.style.transition = "none";
    widget.style.transform = "none";
    widget.style.left = `${originLeft}px`;
    widget.style.top = `${originTop}px`;
    widget.style.right = "auto";
    widget.style.bottom = "auto";
  });

  dragHandle.addEventListener("pointermove", (event) => {
    if (!dragging) return;
    const dx = event.clientX - startX;
    const dy = event.clientY - startY;
    const rect = widget.getBoundingClientRect();
    const maxLeft = window.innerWidth - rect.width - 8;
    const maxTop = window.innerHeight - rect.height - 8;
    const nextLeft = Math.min(Math.max(8, originLeft + dx), Math.max(8, maxLeft));
    const nextTop = Math.min(Math.max(8, originTop + dy), Math.max(8, maxTop));
    widget.style.left = `${nextLeft}px`;
    widget.style.top = `${nextTop}px`;
  });

  const endDrag = (event) => {
    if (!dragging) return;
    dragging = false;
    try { dragHandle.releasePointerCapture(event.pointerId); } catch {}
    widget.style.transition = "";
  };

  dragHandle.addEventListener("pointerup", endDrag);
  dragHandle.addEventListener("pointercancel", endDrag);
}

function widgetWantsPresetStyles(operation) {
  if (operation.useDefaults === true) return true;
  if (operation.useDefaults === false) return false;
  if (operation.widgetVariant && operation.widgetVariant !== "free") {
    return !operation.css || !operation.css.trim();
  }
  return false;
}

function widgetWantsChrome(operation) {
  if (operation.chrome === true) return true;
  if (operation.chrome === false) return false;
  if (operation.widgetVariant && operation.widgetVariant !== "free" && !operation.css) return true;
  return false;
}

function insertWidget(operation) {
  const variant = WIDGET_VARIANTS.has(operation.widgetVariant) ? operation.widgetVariant : "free";
  const theme = detectPageTheme();
  const widget = document.createElement("aside");
  widget.setAttribute(PATCH_ATTR, "true");
  widget.setAttribute(WIDGET_ATTR, "true");
  widget.setAttribute("aria-label", operation.label || "UI Agent widget");
  widget.setAttribute("data-ui-agent-widget-variant", variant);

  applyWidgetGeometry(widget, operation);

  const shadow = widget.attachShadow({ mode: "open" });

  const tokenStyle = document.createElement("style");
  tokenStyle.textContent = widgetTokenCss(theme);
  shadow.append(tokenStyle);

  const usePreset = widgetWantsPresetStyles(operation);
  if (usePreset) {
    const presetStyle = document.createElement("style");
    presetStyle.textContent = widgetPresetCss();
    shadow.append(presetStyle);
  }

  const useChrome = widgetWantsChrome(operation);
  if (useChrome) {
    const chromeStyle = document.createElement("style");
    chromeStyle.textContent = widgetChromeCss();
    shadow.append(chromeStyle);
  }

  if (operation.css && typeof operation.css === "string" && !UNSAFE_CSS.test(operation.css)) {
    const userStyle = document.createElement("style");
    userStyle.textContent = operation.css;
    shadow.append(userStyle);
  }

  if (useChrome) {
    const chromeWrap = document.createElement("div");
    chromeWrap.innerHTML = buildChromeBar(operation.label || "");
    shadow.appendChild(chromeWrap.firstElementChild);
  }

  if (usePreset) {
    const shell = document.createElement("div");
    shell.className = "ui-agent-widget-shell";
    const scroll = document.createElement("div");
    scroll.className = "ui-agent-widget__scroll";
    scroll.appendChild(sanitizeHtml(operation.html || ""));
    shell.appendChild(scroll);
    shadow.appendChild(shell);
  } else {
    const root = document.createElement("div");
    root.className = "uia-root";
    root.appendChild(sanitizeHtml(operation.html || ""));
    shadow.appendChild(root);
  }

  document.body.append(widget);
  bindWidgetInteractions(widget, shadow);
  requestAnimationFrame(() => clampWidgetIntoViewport(widget));
}

function creativeLayerCss(operation, theme) {
  const animation = ANIMATIONS.has(operation.animation) ? operation.animation : "drift";
  const pointerEvents = operation.pointerEvents === "auto" ? "auto" : "none";
  const size = Math.max(24, Math.min(180, Number(operation.size) || 88));
  const tokens = widgetTokens(theme);

  return `
    :host { all: initial; pointer-events: ${pointerEvents}; }
    .ui-agent-layer {
      position: fixed; inset: 0; z-index: 2147483645; pointer-events: ${pointerEvents};
      overflow: hidden; contain: strict;
    }
    .ui-agent-floater {
      position: absolute; left: 12vw; top: 18vh;
      width: ${size}px; height: ${size}px;
      display: grid; place-items: center;
      border-radius: 999px;
      background: radial-gradient(circle at 32% 28%, rgba(255, 255, 255, 0.92), ${tokens.accent} 70%);
      box-shadow: 0 18px 48px rgba(15, 23, 42, 0.28);
      color: ${tokens.accentInk};
      font: 700 13px/1.2 ${theme?.fontFamily || "Inter, ui-sans-serif, system-ui, sans-serif"};
      text-align: center;
      animation: ${animation === "orbit" ? "uiAgentOrbit" : animation === "pulse" ? "uiAgentPulse" : animation === "shimmer" ? "uiAgentShimmer" : animation === "float" ? "uiAgentFloat" : "uiAgentDrift"} 9s ease-in-out infinite alternate;
      will-change: transform;
    }
    .ui-agent-floater * { max-width: 100%; box-sizing: border-box; overflow-wrap: anywhere; }

    @keyframes uiAgentDrift {
      0% { transform: translate3d(0, 0, 0) rotate(-3deg); }
      50% { transform: translate3d(54vw, 18vh, 0) rotate(6deg); }
      100% { transform: translate3d(24vw, 58vh, 0) rotate(-2deg); }
    }
    @keyframes uiAgentOrbit {
      0% { transform: translate3d(4vw, 8vh, 0) rotate(0deg); }
      50% { transform: translate3d(62vw, 48vh, 0) rotate(180deg); }
      100% { transform: translate3d(16vw, 62vh, 0) rotate(360deg); }
    }
    @keyframes uiAgentPulse {
      0% { transform: translate3d(36vw, 32vh, 0) scale(0.92); opacity: 0.72; }
      100% { transform: translate3d(36vw, 32vh, 0) scale(1.08); opacity: 1; }
    }
    @keyframes uiAgentShimmer {
      0% { filter: hue-rotate(0deg) saturate(1); transform: translate3d(20vw, 30vh, 0); }
      50% { filter: hue-rotate(45deg) saturate(1.3); transform: translate3d(60vw, 20vh, 0); }
      100% { filter: hue-rotate(0deg) saturate(1); transform: translate3d(20vw, 30vh, 0); }
    }
    @keyframes uiAgentFloat {
      0% { transform: translate3d(40vw, 70vh, 0); }
      50% { transform: translate3d(40vw, 30vh, 0); }
      100% { transform: translate3d(40vw, 70vh, 0); }
    }

    ${operation.css || ""}
  `;
}

function createCreativeLayer(operation) {
  const host = document.createElement("div");
  host.setAttribute(PATCH_ATTR, "true");
  host.setAttribute(CREATIVE_LAYER_ATTR, "true");
  host.setAttribute("aria-label", operation.label || "UI Agent creative layer");
  const shadow = host.attachShadow({ mode: "open" });
  const style = document.createElement("style");
  style.textContent = creativeLayerCss(operation, detectPageTheme());
  const layer = document.createElement("div");
  layer.className = "ui-agent-layer";
  const floater = document.createElement("div");
  floater.className = "ui-agent-floater";
  floater.appendChild(sanitizeHtml(operation.html || "<span></span>"));
  layer.appendChild(floater);
  shadow.append(style, layer);
  document.documentElement.append(host);
}

function createFreeformLayer(operation) {
  const host = document.createElement("div");
  host.setAttribute(PATCH_ATTR, "true");
  host.setAttribute(CREATIVE_LAYER_ATTR, "true");
  host.setAttribute("aria-label", operation.label || "UI Agent freeform layer");
  const shadow = host.attachShadow({ mode: "open" });
  const pointerEvents = operation.pointerEvents === "auto" ? "auto" : "none";
  const tokens = widgetTokens(detectPageTheme());
  const style = document.createElement("style");
  style.textContent = `
    :host {
      all: initial; pointer-events: ${pointerEvents};
      --uia-accent: ${tokens.accent}; --uia-accent-soft: ${tokens.accentSoft};
      --uia-text: ${tokens.text}; --uia-text-muted: ${tokens.textMuted};
      --uia-surface: ${tokens.surface}; --uia-border: ${tokens.border};
    }
    .ui-agent-freeform-layer {
      position: fixed; inset: 0; z-index: 2147483645;
      pointer-events: ${pointerEvents}; overflow: hidden; contain: layout style paint;
    }
    .ui-agent-freeform-layer *, .ui-agent-freeform-layer *::before, .ui-agent-freeform-layer *::after {
      box-sizing: border-box; max-width: 100vw; max-height: 100vh;
    }
    ${operation.css || ""}
  `;
  const layer = document.createElement("div");
  layer.className = "ui-agent-freeform-layer";
  layer.appendChild(sanitizeHtml(operation.html || ""));
  shadow.append(style, layer);
  document.documentElement.append(host);
  bindWidgetInteractions(host, shadow);
}

function applyRegionOperation(operation) {
  const targets = findTargets(operation.selector);
  targets.forEach((target) => {
    if (!target.hasAttribute(PATCH_ATTR)) {
      target.setAttribute(PREVIOUS_STYLE_ATTR, target.getAttribute("style") || "");
      target.setAttribute(PATCH_ATTR, "true");
    }

    if (operation.action === "replaceRegion") {
      target.replaceChildren(sanitizeHtml(operation.html || ""));
    }

    if (operation.action === "appendToRegion") {
      target.appendChild(sanitizeHtml(operation.html || ""));
    }

    if (operation.action === "restyleRegion") {
      target.style.cssText = `${target.getAttribute(PREVIOUS_STYLE_ATTR) || ""}; ${operation.style || ""}`;
    }
  });

  return targets.length;
}

function applyOperations(operations = []) {
  const results = [];

  operations.forEach((operation) => {
    const targets = findTargets(operation.selector);
    const count = targets.length;

    targets.forEach((target) => {
      if (!target.hasAttribute(PATCH_ATTR)) {
        target.setAttribute(PREVIOUS_STYLE_ATTR, target.getAttribute("style") || "");
        target.setAttribute(PATCH_ATTR, "true");
      }

      if (operation.action === "hide" || operation.action === "remove") {
        target.style.display = "none";
      }

      if (operation.action === "rename") {
        target.textContent = operation.text || "";
      }

      if (operation.action === "emphasize") {
        target.style.outline = "2px solid var(--uia-accent, #2563eb)";
        target.style.outlineOffset = "3px";
        target.style.borderRadius = "8px";
        target.style.transition = "outline-color 160ms ease, box-shadow 160ms ease";
        target.style.boxShadow = "0 0 0 6px rgba(37, 99, 235, 0.10)";
      }

      if (operation.action === "compact") {
        target.style.margin = "4px";
        target.style.padding = "6px";
        target.style.gap = "6px";
      }

      if (operation.action === "moveToTop") {
        target.parentElement?.prepend(target);
      }
    });

    if (["replaceRegion", "appendToRegion", "restyleRegion"].includes(operation.action)) {
      const regionCount = applyRegionOperation(operation);
      results.push({ action: operation.action, selector: operation.selector, count: regionCount });
      return;
    }

    if (operation.action === "createCreativeLayer") {
      createCreativeLayer(operation);
      results.push({ action: operation.action, selector: "viewport", count: 1 });
      return;
    }

    if (operation.action === "createFreeformLayer") {
      createFreeformLayer(operation);
      results.push({ action: operation.action, selector: "viewport", count: 1 });
      return;
    }

    if (operation.action === "insertWidget") {
      insertWidget(operation);
      results.push({ action: operation.action, selector: operation.selector || "body", count: 1 });
      return;
    }

    results.push({ action: operation.action, selector: operation.selector, count });
  });

  patchLog.push(...results);
  patchLog = patchLog.slice(-PATCH_LOG_LIMIT);

  return results;
}

function applyBehaviorPatch(item) {
  const recipe = item.recipe || item.label || "custom";

  if (recipe === "focusFirstField") {
    const target = document.querySelector("input:not([type='hidden']):not([disabled]), textarea:not([disabled]), select:not([disabled])");
    target?.focus();
    scriptPatchCount += target ? 1 : 0;
    return { action: "behavior", recipe, count: target ? 1 : 0 };
  }

  if (recipe === "clickSelector") {
    const target = findTargets(item.selector)[0];
    target?.click();
    scriptPatchCount += target ? 1 : 0;
    return { action: "behavior", recipe, selector: item.selector, count: target ? 1 : 0 };
  }

  if (recipe === "scrollToSelector") {
    const target = findTargets(item.selector)[0];
    target?.scrollIntoView({ behavior: "smooth", block: "center" });
    scriptPatchCount += target ? 1 : 0;
    return { action: "behavior", recipe, selector: item.selector, count: target ? 1 : 0 };
  }

  return {
    action: "behavior",
    recipe,
    count: 0,
    error: "Arbitrary inline JavaScript is blocked by page/extension CSP. Use behavior recipes or DOM/CSS/widget operations."
  };
}

function applyBehaviorPatches(behaviors = []) {
  if (!Array.isArray(behaviors)) return [];

  const results = behaviors.slice(0, 5).map((item) => applyBehaviorPatch(item || {}));
  patchLog.push(...results);
  patchLog = patchLog.slice(-PATCH_LOG_LIMIT);
  return results;
}

function resetChanges() {
  const style = document.getElementById(STYLE_ID);
  if (style) style.textContent = "";
  cssPatches = [];
  patchLog = [];
  scriptPatchCount = 0;
  restoredPatchKey = "";
  patchSnapshots = [];

  document.querySelectorAll(`[${PATCH_ATTR}]`).forEach((element) => {
    if (element.hasAttribute(WIDGET_ATTR) || element.hasAttribute(CREATIVE_LAYER_ATTR)) {
      element.remove();
      return;
    }

    const previousStyle = element.getAttribute(PREVIOUS_STYLE_ATTR);
    if (previousStyle) {
      element.setAttribute("style", previousStyle);
    } else {
      element.removeAttribute("style");
    }

    element.removeAttribute(PATCH_ATTR);
    element.removeAttribute(PREVIOUS_STYLE_ATTR);
  });
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type === "PING_UI_AGENT") {
    sendResponse({ ok: true });
    return true;
  }

  if (message?.type === "GET_PAGE_CONTEXT") {
    sendResponse({ ok: true, context: collectPageContext() });
    return true;
  }

  if (message?.type === "CLONE_PAGE_FOR_AGENT") {
    sendResponse({ ok: true, clone: clonePageForAgent() });
    return true;
  }

  if (message?.type === "GET_PAGE_HEALTH") {
    sendResponse({ ok: true, health: pageHealth() });
    return true;
  }

  if (message?.type === "DISCOVER_PAGE") {
    discoverPage()
      .then((discovery) => sendResponse({ ok: true, discovery }))
      .catch((error) => sendResponse({ ok: false, error: error.message }));
    return true;
  }

  if (message?.type === "APPLY_UI_PATCH") {
    try {
      const validation = validatePatch(message.patch);
      if (!validation.ok) {
        sendResponse({ ok: false, error: validation.errors.join(" ") });
        return true;
      }

      patchSnapshots.push(snapshotPatchState());
      patchSnapshots = patchSnapshots.slice(-12);

      applyCss(message.patch?.css || "");
      const results = [
        ...applyOperations(message.patch?.operations || []),
        ...applyBehaviorPatches(message.patch?.behaviors || message.patch?.javascript || [])
      ];
      sendResponse({ ok: true, results, snapshotCount: patchSnapshots.length });
    } catch (error) {
      sendResponse({ ok: false, error: error.message });
    }
    return true;
  }

  if (message?.type === "ROLLBACK_LAST_PATCH") {
    const snapshot = patchSnapshots.pop();
    if (!snapshot) {
      sendResponse({ ok: false, error: "No patch snapshot is available." });
      return true;
    }

    restorePatchSnapshot(snapshot);
    sendResponse({ ok: true, health: pageHealth(), snapshotCount: patchSnapshots.length });
    return true;
  }

  if (message?.type === "RESET_UI_AGENT") {
    resetChanges();
    sendResponse({ ok: true });
    return true;
  }

  return false;
});

async function restoreSavedPatch() {
  const key = pagePatchKey();
  const stored = await chrome.storage.local.get({ [STORAGE_KEY]: {} });
  const saved = stored[STORAGE_KEY]?.[key];

  if (!saved || restoredPatchKey === key) return;
  restoredPatchKey = key;

  if (saved.patch?.css) applyCss(saved.patch.css, "replace");
  applyOperations(saved.patch?.operations || []);
  applyBehaviorPatches(saved.patch?.behaviors || []);
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", () => restoreSavedPatch().catch(() => {}), { once: true });
} else {
  restoreSavedPatch().catch(() => {});
}
