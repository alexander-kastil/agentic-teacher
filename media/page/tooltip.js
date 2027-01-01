// The one tooltip of the page, drawn like a VS Code hover. An element asks for it with data-tip and, for a muted second
// line, data-tip-sub.
const tooltip = document.createElement("div");
tooltip.className = "tooltip";
tooltip.setAttribute("role", "tooltip");
tooltip.setAttribute("aria-hidden", "true");
tooltip.hidden = true;
document.body.append(tooltip);
let tipTimer;
/** The element under the pointer; it does not ask again until the pointer has left it. */
let tipOver;
const hideTip = () => {
  clearTimeout(tipTimer);
  tooltip.hidden = true;
};
/** Below the element, or above it without room; a menu entry has it at its side, clear of the other entries. */
const showTip = (element) => {
  // The icon of an open menu would only cover it.
  if (!element.isConnected || !element.getClientRects().length || element.matches('[data-menu][aria-expanded="true"]')) return;
  const line = (tag, text) => {
    const part = document.createElement(tag);
    part.textContent = text;
    return part;
  };
  const { tip, tipSub } = element.dataset;
  tooltip.replaceChildren(line("b", tip), ...(tipSub ? [line("span", tipSub)] : []));
  tooltip.style.left = tooltip.style.top = "0px";
  tooltip.hidden = false;
  const at = element.getBoundingClientRect();
  const { offsetWidth: width, offsetHeight: height } = tooltip;
  const { clientWidth, clientHeight } = document.documentElement;
  const within = (value, size, room) => Math.max(4, Math.min(value, room - size - 4));
  let left = at.left;
  let top = at.bottom + 4 + height > clientHeight - 4 ? at.top - height - 4 : at.bottom + 4;
  const side = element.getAttribute("role") !== "menuitem" ? undefined : at.right + 8 + width <= clientWidth - 4 ? at.right + 8 : at.left - width - 8;
  // A menu as wide as the window has no side left, so the tooltip stays below or above.
  if (side >= 4) {
    left = side;
    top = at.top;
  }
  tooltip.style.left = within(left, width, clientWidth) + "px";
  tooltip.style.top = within(top, height, clientHeight) + "px";
};
const askTip = (element, delay) => {
  hideTip();
  if (element) tipTimer = setTimeout(() => showTip(element), delay);
};
document.addEventListener("pointerover", (e) => {
  const element = e.target.closest?.("[data-tip]") ?? undefined;
  if (element === tipOver) return;
  tipOver = element;
  askTip(element, 400);
});
document.documentElement.addEventListener("pointerleave", () => {
  tipOver = undefined;
  hideTip();
});
// The short wait lets the scroll that brings a focused element into view pass first.
document.addEventListener("focusin", (e) => {
  if (e.target.matches("[data-tip]:focus-visible")) askTip(e.target, 60);
});
document.addEventListener("focusout", hideTip);
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") hideTip();
}, true);
document.addEventListener("click", hideTip, true);
document.addEventListener("scroll", hideTip, true);
addEventListener("resize", hideTip);
addEventListener("blur", hideTip);
