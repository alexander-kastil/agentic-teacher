// What a template needs for an element with a tooltip (media/page/tooltip.js). No vscode import.

/** The two lines of a tooltip, the second one muted. */
export const tip = (first: string, second?: string): { tip: string; sub: string | undefined } => ({ tip: first, sub: second || undefined });

/** The same for a control, whose name says both lines in one. */
export const named = (first: string, second?: string): { label: string; tip: string; sub: string | undefined } => ({
  label: second ? `${first}, ${second}` : first,
  ...tip(first, second),
});
