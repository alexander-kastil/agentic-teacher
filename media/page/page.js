// Presses are sent on as the message their element carries; what only changes the page is done here.
// tooltip.js and, for a page with a text, blocks.js follow in the same script element.
const vscode = acquireVsCodeApi();
const send = (message) => vscode.postMessage(message);
const closeMenus = (except) => {
  for (const menu of document.querySelectorAll(".menu:not([hidden])")) {
    if (menu === except) continue;
    menu.hidden = true;
    menu.previousElementSibling.setAttribute("aria-expanded", "false");
  }
};
/** Fixed to the window, so the pane cuts nothing off: below its icon, above it without room. A cut name gets a tooltip. */
const placeMenu = (trigger, menu) => {
  menu.style.left = menu.style.top = "0px";
  const at = trigger.getBoundingClientRect();
  const { offsetWidth: width, offsetHeight: height } = menu;
  const { clientWidth, clientHeight } = document.documentElement;
  const top = at.bottom + height <= clientHeight - 8 ? at.bottom : at.top - height >= 8 ? at.top - height : clientHeight - height - 8;
  menu.style.left = Math.max(8, Math.min(at.right - width, clientWidth - width - 8)) + "px";
  menu.style.top = Math.max(8, top) + "px";
  for (const item of menu.children) {
    if (item.scrollWidth > item.clientWidth) item.dataset.tip = item.textContent;
    else delete item.dataset.tip;
  }
};
document.addEventListener("scroll", (e) => {
  if (!e.target.closest?.(".menu")) closeMenus();
}, true);
addEventListener("resize", () => closeMenus());
// As in a VS Code menu, one row is marked: the one under the pointer takes the focus.
// A move, not a pointerover: a menu that scrolls under a resting pointer keeps the row the keys chose.
document.addEventListener("pointermove", (e) => e.target.closest?.('[role="menuitem"]')?.focus({ preventScroll: true }));
// Every page starts at its top; the webview would keep the scroll of the one before.
addEventListener("load", () => setTimeout(() => scrollTo(0, 0)));
const wide = matchMedia("(min-width:701px)");
const pane = () => document.querySelector(".resources");
/** The part that is not on show cannot take focus; a stacked layout has no rail. */
const syncRail = () => {
  const aside = pane();
  if (!aside) return;
  const on = aside.classList.contains("collapsed") && wide.matches;
  aside.querySelector(".full").toggleAttribute("inert", on);
  aside.querySelector(".rail").toggleAttribute("inert", !on);
};
/** Without a repaint, so one CSS transition runs. Focus follows only a key press made inside the part that goes away. */
const setRail = (collapsed, byMouse) => {
  const aside = pane();
  if (!aside) return;
  const hadFocus = aside.contains(document.activeElement) && !byMouse;
  aside.classList.add("animated");
  aside.classList.toggle("collapsed", collapsed);
  syncRail();
  if (hadFocus && wide.matches) aside.querySelector(collapsed ? ".rail [data-collapse]" : ".full [data-collapse]").focus();
  send({ type: "rail", collapsed });
};
wide.addEventListener("change", syncRail);
syncRail();
// A teaching of another module draws the page again: the section stays the way the person left it.
const teachings = document.querySelector('[data-section="teachings"]');
if (teachings) {
  teachings.open = vscode.getState()?.teachings === true;
  teachings.addEventListener("toggle", () => vscode.setState({ ...vscode.getState(), teachings: teachings.open }));
}
document.addEventListener("keydown", (e) => {
  if (!e.altKey || !e.shiftKey || e.ctrlKey || e.metaKey || e.code !== "KeyB" || !pane() || !wide.matches) return;
  e.preventDefault();
  setRail(!pane().classList.contains("collapsed"));
});
document.addEventListener("click", (e) => {
  const account = e.target.closest("#sign-in, #sign-out");
  if (account) return send({ type: account.id === "sign-in" ? "signIn" : "signOut" });
  const collapse = e.target.closest("[data-collapse]");
  if (collapse) return setRail(!pane().classList.contains("collapsed"), e.detail > 0);
  const jump = e.target.closest("[data-rail]");
  if (jump) {
    setRail(false, e.detail > 0);
    const section = document.querySelector('[data-section="' + jump.dataset.rail + '"]');
    section.open = true;
    if (e.detail === 0) section.querySelector("summary").focus({ preventScroll: true });
    section.parentElement.scrollTop = section.offsetTop - section.parentElement.offsetTop;
    return;
  }
  const trigger = e.target.closest("[data-menu]");
  const menu = trigger?.nextElementSibling;
  closeMenus(menu);
  if (menu) {
    menu.hidden = !menu.hidden;
    trigger.setAttribute("aria-expanded", String(!menu.hidden));
    if (!menu.hidden) {
      placeMenu(trigger, menu);
      menu.firstElementChild.focus({ preventScroll: true });
    }
    return;
  }
  if (e.target.closest("a")) return;
  const target = e.target.closest("[data-msg]");
  if (target) send(JSON.parse(target.dataset.msg));
});
document.addEventListener("keydown", (e) => {
  const menu = e.target.closest?.(".downloads")?.querySelector(".menu:not([hidden])");
  if (menu) {
    const items = [...menu.children];
    const at = items.indexOf(e.target);
    const to = { ArrowDown: (at + 1) % items.length, ArrowUp: (at + items.length - 1) % items.length, Home: 0, End: items.length - 1 }[e.key];
    if (to !== undefined) items[to].focus();
    else if (e.key === "Escape") { closeMenus(); menu.previousElementSibling.focus(); }
    else return;
    return e.preventDefault();
  }
  if (e.key === "Escape") closeMenus();
  if ((e.key === "Enter" || e.key === " ") && e.target.matches("li.card[data-msg][tabindex]")) {
    e.preventDefault();
    send(JSON.parse(e.target.dataset.msg));
  }
});
window.addEventListener("message", ({ data }) => {
  const content = document.getElementById("content");
  if (data?.type !== "show" || !content) return;
  content.innerHTML = data.contentHtml;
  const mark = (element, on, value) => (on ? element.setAttribute("aria-current", value) : element.removeAttribute("aria-current"));
  for (const e of document.querySelectorAll("[data-id]")) mark(e, e.dataset.id === data.current, "true");
  for (const e of document.querySelectorAll("[data-rail]")) mark(e, e.dataset.rail === data.rail, "true");
  const section = data.rail && data.rail !== "teachings" && document.querySelector('[data-section="' + data.rail + '"]');
  if (section) section.open = true;
  dressBlocks();
  if (content.getBoundingClientRect().top < 0 || matchMedia("(max-width:700px)").matches) content.scrollIntoView();
});
