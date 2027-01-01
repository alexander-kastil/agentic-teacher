// The blocks of a rendered text the page works on. No vscode import: unit-testable with node:test.

// VS Code's mermaid extension wraps the source in a div, plain Markdown in a code element with the language class.
const MERMAID = /<(pre|div)>\s*<(div|code) class="(?:[^"]*\s)?(?:language-)?mermaid(?:\s[^"]*)?">([\s\S]*?)<\/\2>\s*<\/\1>/g;

/** Makes every Mermaid block of a sanitized text one `pre.mermaid` that holds its source, which is what shows if it cannot be drawn. */
export const markMermaid = (html: string): string => html.replace(MERMAID, (_, __, ___, source) => `<pre class="mermaid">${source}</pre>`);

/** A Markdown text without the YAML block at its start, which VS Code would draw as a table. A text that opens with a plain rule stays as it is. */
export function withoutFrontMatter(markdown: string): string {
  return markdown.replace(/^\uFEFF?---[ \t]*\r?\n(?=[\w-]+[ \t]*:)[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/, "");
}

/** What the copy button of a code block copies: the block as it reads, without the empty line at its end. Runs in the page too. */
export function blockText(text: string): string {
  return text.replace(/(\r?\n[ \t]*)+$/, "");
}
