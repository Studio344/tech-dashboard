import { type HeadTag, readHead } from "./head-tags.ts";

export interface LocalizedMetadataContext {
  request: Request;
  next(): Promise<Response>;
}

export interface LocalizedHtmlResult {
  html: string;
  localizedKeys: string[];
}

export const REQUIRED_LOCALIZED_META_KEYS = [
  "title",
  "description",
  "og:title",
  "og:description",
  "og:url",
  "og:image:alt",
  "og:locale",
  "og:locale:alternate",
  "twitter:title",
  "twitter:description",
  "twitter:image:alt",
] as const;

function decodeHtmlAttribute(value: string): string {
  return value.replace(
    /&(?:amp|quot|apos|lt|gt|#39|#(\d+)|#x([0-9a-f]+));/gi,
    (entity, decimal: string | undefined, hexadecimal: string | undefined) => {
      if (decimal) return String.fromCodePoint(Number.parseInt(decimal, 10));
      if (hexadecimal) return String.fromCodePoint(Number.parseInt(hexadecimal, 16));
      const named: Record<string, string> = {
        "&amp;": "&",
        "&quot;": '"',
        "&apos;": "'",
        "&lt;": "<",
        "&gt;": ">",
        "&#39;": "'",
      };
      return named[entity.toLowerCase()] ?? entity;
    },
  );
}

function escapeHtmlText(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

function escapeHtmlAttribute(value: string): string {
  return escapeHtmlText(value)
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function attributeValue(tag: HeadTag, name: string): string | null {
  const attribute = tag.attributes.get(name);
  return attribute ? decodeHtmlAttribute(attribute.value) : null;
}

/** Replaces `html.slice(start, end)`. */
interface Edit {
  start: number;
  end: number;
  text: string;
}

function setAttribute(tag: HeadTag, name: string, value: string): Edit {
  const text = `="${escapeHtmlAttribute(value)}"`;
  const attribute = tag.attributes.get(name);
  return attribute
    ? { start: attribute.start, end: attribute.end, text }
    : { start: tag.attributesEnd, end: tag.attributesEnd, text: ` ${name}${text}` };
}

export function localizeGeneratedMetadataHtml(
  html: string,
  lang: "en",
): LocalizedHtmlResult {
  const { tags } = readHead(html);
  const edits: Edit[] = [];
  const localizedKeys: string[] = [];

  const root = tags.find(({ name }) => name === "html");
  if (root) edits.push(setAttribute(root, "lang", lang), setAttribute(root, "data-lang", lang));

  // "canonical" is not a required key: noindex shells such as /search/ have none.
  for (const key of [...REQUIRED_LOCALIZED_META_KEYS, "canonical"]) {
    const element = key === "title" ? "title" : key === "canonical" ? "link" : "meta";
    const [tag, duplicate] = tags.filter(
      (candidate) => candidate.name === element && attributeValue(candidate, "data-meta-key") === key,
    );
    const localized = tag && !duplicate ? attributeValue(tag, `data-meta-content-${lang}`) : null;
    if (!tag || localized === null) continue;
    edits.push(tag.text
      ? { ...tag.text, text: escapeHtmlText(localized) }
      : setAttribute(tag, element === "link" ? "href" : "content", localized));
    localizedKeys.push(key);
  }

  let output = "";
  let copied = 0;
  for (const { start, end, text } of edits.sort((a, b) => a.start - b.start)) {
    output += html.slice(copied, start) + text;
    copied = end;
  }
  return { html: output + html.slice(copied), localizedKeys };
}

export function localizedMetadataUnavailable(): Response {
  return new Response("Localized metadata unavailable", {
    status: 500,
    headers: {
      "Cache-Control": "no-store",
      "Content-Type": "text/plain; charset=utf-8",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

export function isHtmlResponse(response: Response): boolean {
  return /^text\/html\b/i.test(response.headers.get("content-type") ?? "");
}

/** `source` with its body replaced by localized HTML, minus stale validators. */
export function englishHtmlResponse(html: BodyInit, source: Response): Response {
  const headers = new Headers(source.headers);
  headers.delete("content-encoding");
  headers.delete("content-length");
  headers.delete("etag");
  headers.delete("last-modified");
  headers.set("Content-Language", "en");
  headers.set("X-Content-Type-Options", "nosniff");

  return new Response(html, {
    status: source.status,
    statusText: source.statusText,
    headers,
  });
}

export async function handleLocalizedMetadataRequest(
  context: LocalizedMetadataContext,
): Promise<Response> {
  const url = new URL(context.request.url);
  if (context.request.method !== "GET" || url.searchParams.get("lang") !== "en") {
    return context.next();
  }

  const response = await context.next();
  if (!response.ok || !isHtmlResponse(response)) return response;

  const localized = localizeGeneratedMetadataHtml(await response.text(), "en");
  const localizedKeys = new Set(localized.localizedKeys);
  if (REQUIRED_LOCALIZED_META_KEYS.some((key) => !localizedKeys.has(key))) {
    return localizedMetadataUnavailable();
  }

  return englishHtmlResponse(localized.html, response);
}
