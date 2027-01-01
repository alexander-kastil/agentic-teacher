// What the page does with the blocks of a text: a copy button on code, and Mermaid diagrams.
// blockText (src/textBlocks.ts) is put in front of the script; the script element names the Mermaid file in data-mermaid.
const pageScript = document.currentScript;
const glyph = (path) => '<svg class="icon small" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="' + path + '"/></svg>';
const COPY = "M19,21H8V7H19M19,5H8A2,2 0 0,0 6,7V21A2,2 0 0,0 8,23H19A2,2 0 0,0 21,21V7A2,2 0 0,0 19,5M16,1H4A2,2 0 0,0 2,3V17H4V3H16V1Z";
const DONE = "M21,7L9,19L3.5,13.5L4.91,12.09L9,16.17L19.59,5.59L21,7Z";
const addCopy = (pre) => {
  if (pre.parentElement.classList.contains("code")) return;
  const box = document.createElement("div");
  box.className = "code";
  const button = document.createElement("button");
  button.type = "button";
  button.className = "copy";
  button.dataset.tip = "Copy code to the clipboard";
  button.setAttribute("aria-label", "Copy code to the clipboard");
  button.innerHTML = glyph(COPY);
  let back;
  button.addEventListener("click", async () => {
    await navigator.clipboard.writeText(blockText(pre.textContent));
    button.innerHTML = glyph(DONE);
    clearTimeout(back);
    back = setTimeout(() => (button.innerHTML = glyph(COPY)), 1500);
  });
  pre.replaceWith(box);
  box.append(pre, button);
};
/** Loaded once, and only for a text that holds a diagram. */
let mermaidLoaded;
const loadMermaid = () =>
  (mermaidLoaded ??= new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.nonce = pageScript.nonce;
    script.src = pageScript.dataset.mermaid;
    script.onload = () => resolve(window.mermaid);
    script.onerror = reject;
    document.head.append(script);
  }));
/** The diagrams take the colours of the theme the page has now. */
const dress = (mermaid) => {
  const css = getComputedStyle(document.documentElement);
  const of = (name, fallback) => css.getPropertyValue("--vscode-" + name).trim() || fallback;
  const dark = !document.body.classList.contains("vscode-light") && !document.body.classList.contains("vscode-high-contrast-light");
  const ink = of("foreground", dark ? "#cccccc" : "#333333");
  const paper = of("editor-background", dark ? "#1f1f1f" : "#ffffff");
  const fill = of("editorWidget-background", paper);
  const edge = of("contrastBorder", of("textLink-foreground", ink));
  mermaid.initialize({
    startOnLoad: false,
    securityLevel: "strict",
    suppressErrorRendering: true,
    // A diagram may not bring its own style sheet or change these.
    secure: ["secure", "securityLevel", "startOnLoad", "maxTextSize", "maxEdges", "suppressErrorRendering", "theme", "themeVariables", "themeCSS", "fontFamily"],
    theme: "base",
    // No shadows, and a label wraps at its words, not inside a long name.
    look: "classic",
    flowchart: { wrappingWidth: 360 },
    fontFamily: getComputedStyle(document.body).fontFamily,
    themeVariables: {
      darkMode: dark, background: paper, fontFamily: getComputedStyle(document.body).fontFamily,
      primaryColor: fill, primaryTextColor: ink, primaryBorderColor: edge, lineColor: ink, textColor: ink,
      secondaryColor: paper, tertiaryColor: paper, noteBkgColor: fill, noteTextColor: ink, noteBorderColor: edge,
    },
  });
};
let drawn = 0;
let drawing = Promise.resolve();
const draw = () => {
  drawing = drawing.then(async () => {
    const blocks = [...document.querySelectorAll(".prose pre.mermaid, .prose .diagram")];
    if (!blocks.length) return;
    const mermaid = await loadMermaid().catch(() => undefined);
    if (mermaid) dress(mermaid);
    for (const block of blocks) {
      const source = block.dataset.source ?? block.textContent;
      try {
        const { svg } = await mermaid.render("diagram-" + ++drawn, source);
        const diagram = document.createElement("div");
        diagram.className = "diagram";
        diagram.dataset.source = source;
        diagram.innerHTML = svg;
        (block.parentElement.classList.contains("code") ? block.parentElement : block).replaceWith(diagram);
      } catch {
        if (block.matches("pre")) addCopy(block);
      }
    }
  });
};
const dressBlocks = () => {
  for (const pre of document.querySelectorAll(".prose pre:not(.mermaid)")) addCopy(pre);
  draw();
};
dressBlocks();
let theme = document.body.className + document.documentElement.getAttribute("style");
const watch = new MutationObserver(() => {
  const now = document.body.className + document.documentElement.getAttribute("style");
  if (now !== theme) {
    theme = now;
    draw();
  }
});
watch.observe(document.body, { attributes: true, attributeFilter: ["class"] });
watch.observe(document.documentElement, { attributes: true, attributeFilter: ["style"] });
