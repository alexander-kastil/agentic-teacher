// Runs in the head, before the first picture can fail.
document.addEventListener("error", (e) => {
  if (!(e.target instanceof HTMLImageElement)) return;
  // A class card shows the mark instead; a picture the server does not have is left out.
  if (e.target.closest(".image")) e.target.parentElement.classList.add("missing");
  else e.target.remove();
}, true);
