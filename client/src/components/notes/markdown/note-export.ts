import { HEADING_TAG_SET, normalizeListStructure, stripLiveSyntaxArtifacts } from "./note-dom";
import { getLiBulletMarker, getLiDelimMarker } from "./note-specs";

export function noteHtmlToMarkdown(html: string): string {
  if (!html) return "";
  const doc = new DOMParser().parseFromString(html, "text/html");
  stripLiveSyntaxArtifacts(doc.body);
  normalizeListStructure(doc.body);

  const renderInline = (node: Node): string => {
    if (node.nodeType === Node.TEXT_NODE) {
      return (node.nodeValue || "").replace(/\u200B/g, "");
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return "";
    const el = node as HTMLElement;
    const tag = el.tagName.toLowerCase();
    const inner = Array.from(el.childNodes).map(renderInline).join("");
    if (tag === "br") return "\n";
    if (tag === "strong" || tag === "b") return inner ? `**${inner}**` : "";
    if (tag === "em" || tag === "i") return inner ? `*${inner}*` : "";
    if (tag === "s" || tag === "del" || tag === "strike") return inner ? `~~${inner}~~` : "";
    if (tag === "mark") return inner ? `==${inner}==` : "";
    if (tag === "code") return inner ? `\`${inner}\`` : "";
    if (tag === "a") {
      const href = el.getAttribute("href") || "";
      return href ? `[${inner || href}](${href})` : inner;
    }
    if (tag === "input" || tag === "img") return "";
    return inner;
  };

  const renderBlock = (node: Node, indent = ""): string => {
    if (node.nodeType === Node.TEXT_NODE) {
      return (node.nodeValue || "").replace(/\u200B/g, "").trim();
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return "";
    const el = node as HTMLElement;
    const tag = el.tagName.toLowerCase();

    if (tag === "hr") return "---";
    if (tag === "pre") {
      const codeEl = el.querySelector("code");
      const lang = codeEl?.getAttribute("data-lang") || "";
      const source = (codeEl ?? el).cloneNode(true) as HTMLElement;
      source.querySelectorAll("br[data-code-eol]").forEach((br) => br.remove());
      source.querySelectorAll("br").forEach((br) => br.replaceWith(doc.createTextNode("\n")));
      const code = (source.textContent || "").replace(/\u200B/g, "").trimEnd();
      return `\`\`\`${lang}\n${code}\n\`\`\``;
    }
    if (HEADING_TAG_SET.has(tag)) {
      const level = Number.parseInt(tag.slice(1), 10) || 1;
      const text = renderInline(el).trim();
      return text ? `${"#".repeat(level)} ${text}` : "";
    }
    if (tag === "blockquote") {
      const hasBlockChildren = Array.from(el.children).some((c) =>
        ["p", "div", "blockquote", "ul", "ol", "pre", "h1", "h2", "h3", "h4", "h5", "h6"].includes(
          c.tagName.toLowerCase(),
        ),
      );
      const text = hasBlockChildren
        ? Array.from(el.childNodes)
            .map((c) => renderBlock(c))
            .filter(Boolean)
            .join("\n")
        : renderInline(el).trim();
      return text
        ? text
            .split("\n")
            .map((line) => `> ${line}`)
            .join("\n")
        : "";
    }
    if (tag === "ul" || tag === "ol") {
      const parsedStart = Number.parseInt(el.getAttribute("start") || "1", 10);
      const start = Number.isNaN(parsedStart) ? 1 : parsedStart;
      return Array.from(el.children)
        .filter((c) => c.tagName.toLowerCase() === "li")
        .map((li, idx) => {
          const isTask = li.hasAttribute("data-task");
          const input = li.querySelector(
            ':scope > input[type="checkbox"]',
          ) as HTMLInputElement | null;
          const isChecked =
            li.getAttribute("data-checked") === "true" || Boolean(input?.hasAttribute("checked"));
          const nested = Array.from(li.children).filter((c) => ["UL", "OL"].includes(c.tagName));
          const ownText = Array.from(li.childNodes)
            .filter(
              (c) =>
                c.nodeType !== Node.ELEMENT_NODE || !["UL", "OL"].includes((c as Element).tagName),
            )
            .map(renderInline)
            .join("")
            .trim()
            .replace(/\n+/g, `\n${indent}  `);
          const bullet = getLiBulletMarker(li as HTMLElement);
          const delim = getLiDelimMarker(li as HTMLElement);
          const prefix = isTask
            ? `${bullet} [${isChecked ? "x" : " "}] `
            : tag === "ol"
              ? `${start + idx}${delim} `
              : `${bullet} `;
          const nestedMd = nested.map((n) => renderBlock(n, `${indent}  `)).filter(Boolean);
          return [`${indent}${prefix}${ownText}`, ...nestedMd].join("\n");
        })
        .filter(Boolean)
        .join("\n");
    }

    const text = renderInline(el).trim();
    return text;
  };

  return Array.from(doc.body.childNodes)
    .map((n) => renderBlock(n))
    .filter(Boolean)
    .join("\n\n");
}
