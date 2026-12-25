/**
 * Reads the <head> of a generated page the way a browser does.
 *
 * Article titles and summaries come from other sites, and Astro escapes only
 * `&` and `"` in an attribute value. A title that mentions `<meta …>` or
 * `<body>` therefore stands in the page as it is. A text search takes it for a
 * tag, and rewriting that "tag" ends the value early: the rest of the title
 * becomes markup.
 */

export interface HeadAttribute {
  /** As written, still encoded. */
  value: string;
  /** Range of `="value"`, counted from the end of the name. */
  start: number;
  end: number;
}

export interface HeadTag {
  name: string;
  /** By lower-case name. Of two with the same name, a browser uses the first. */
  attributes: Map<string, HeadAttribute>;
  /** Where the last attribute ends, which is where another one can be added. */
  attributesEnd: number;
  /** Range of the text up to the end tag, for the elements in TEXT_ENDS. */
  text?: { start: number; end: number };
}

export interface PageHead {
  /** The start tags in front of <body>. */
  tags: HeadTag[];
  /** Index of the <body> tag, or -1 without one. */
  bodyStart: number;
}

// The patterns below are sticky: they match at lastIndex or not at all. HTML
// whitespace is spelled out because \s also covers a no-break space.
const TAG = /<(\/?)([a-z][^\t\n\f\r />]*)/iy;
/** A comment or the doctype. Without an end, it takes the rest of the page. */
const COMMENT = /<!--(?:-?>|[^]*?(?:--!?>|$))|<[!?/][^>]*(?:>|$)/y;
const BEFORE_ATTRIBUTE = /[\t\n\f\r /]*/y;
const ATTRIBUTE_NAME = /[^\t\n\f\r />][^\t\n\f\r />=]*/y;
const EQUALS = /[\t\n\f\r ]*=[\t\n\f\r ]*/y;
const ATTRIBUTE_VALUE = /"([^"]*)"|'([^']*)'|([^\t\n\f\r >"'][^\t\n\f\r >]*)/y;

/** These elements hold text: what looks like a tag in there is none, up to their own end tag. */
const TEXT_ENDS = new Map(
  ["title", "script", "style", "noscript"].map((name) =>
    [name, new RegExp(`</${name}(?=[\\t\\n\\f\\r />])`, "gi")]),
);

function matchFrom(pattern: RegExp, html: string, index: number): RegExpExecArray | null {
  pattern.lastIndex = index;
  return pattern.exec(html);
}

/** Null when the tag is cut off, for example by a quote that never closes: a browser drops it. */
function readAttributes(
  html: string,
  from: number,
): { attributes: Map<string, HeadAttribute>; attributesEnd: number; tagEnd: number } | null {
  const attributes = new Map<string, HeadAttribute>();
  let attributesEnd = from;
  for (;;) {
    const at = attributesEnd + (matchFrom(BEFORE_ATTRIBUTE, html, attributesEnd)?.[0].length ?? 0);
    if (html[at] === ">") return { attributes, attributesEnd, tagEnd: at + 1 };
    const name = matchFrom(ATTRIBUTE_NAME, html, at)?.[0];
    if (!name) return null;

    const start = at + name.length;
    let end = start;
    let value = "";
    const equals = matchFrom(EQUALS, html, start);
    if (equals) {
      end += equals[0].length;
      const written = matchFrom(ATTRIBUTE_VALUE, html, end);
      if (!written && html[end] !== ">") return null;
      value = written?.[1] ?? written?.[2] ?? written?.[3] ?? "";
      end += written?.[0].length ?? 0;
    }
    const key = name.toLowerCase();
    if (!attributes.has(key)) attributes.set(key, { value, start, end });
    attributesEnd = end;
  }
}

export function readHead(html: string): PageHead {
  const tags: HeadTag[] = [];
  let next = 0;
  for (;;) {
    const start = html.indexOf("<", next);
    if (start < 0) break;

    const tag = matchFrom(TAG, html, start);
    if (!tag) {
      // Either a comment, or a "<" that is text.
      next = start + (matchFrom(COMMENT, html, start)?.[0].length ?? 1);
      continue;
    }

    const rest = readAttributes(html, start + tag[0].length);
    if (!rest) break;
    const { attributes, attributesEnd } = rest;
    next = rest.tagEnd;
    if (tag[1] === "/") continue;

    const name = tag[2]!.toLowerCase();
    if (name === "body") return { tags, bodyStart: start };
    const textEnd = TEXT_ENDS.get(name);
    if (!textEnd) {
      tags.push({ name, attributes, attributesEnd });
      continue;
    }
    const close = matchFrom(textEnd, html, next);
    if (!close) break;
    tags.push({ name, attributes, attributesEnd, text: { start: next, end: close.index } });
    next = close.index;
  }
  return { tags, bodyStart: -1 };
}
