import { appendixHeading, formHeading, signatureStart } from "./reader-layout.ts";
import { normalizeLegalDocumentText } from "./legal-text-normalization.ts";
import type { DocumentDetail, ProvisionDetail } from "./types.ts";

const ARTICLE_PATTERN = /^\s*Điều\s+(\d+[a-zA-Z]?)\s*[.:]?\s*([^\n]*)$/gimu;

function attachmentStarts(text: string, from: number) {
  const starts: { index: number; length: number; identifier: string; rest: string; heading?: string; kind: "appendix" | "form" }[] = [];
  let inTable = false;
  for (const match of text.matchAll(/^.+$/gmu)) {
    const line = match[0].trim();
    if (line === "[/TABLE]") inTable = false;
    if (line === "[TABLE]") inTable = true;
    if (match.index < from || inTable) continue;
    const appendix = appendixHeading(line);
    const form = appendix ? null : formHeading(line, text.slice(match.index + match[0].length, match.index + match[0].length + 600));
    const heading = appendix ?? form;
    if (heading) {
      const previous = starts.at(-1);
      const precedingText = previous ? text.slice(previous.index + previous.length, match.index).trim() : "";
      if (form && previous?.kind === "appendix" && !previous.rest && !precedingText) {
        previous.kind = "form";
        continue;
      }
      if (appendix?.identifier === "Phụ lục" && !appendix.rest && previous?.kind === "form"
        && /^(?:\(\s*(?:Kèm theo|Ban hành kèm theo)[^)]*\))?$/iu.test(precedingText)) continue;
      starts.push({ index: match.index, length: match[0].length, kind: appendix ? "appendix" : "form", ...heading });
    }
  }
  return starts;
}

function normalizeText(value: string) {
  return normalizeLegalDocumentText(value);
}

function matchesArticles(value: string) {
  return [...value.matchAll(new RegExp(ARTICLE_PATTERN.source, ARTICLE_PATTERN.flags))];
}

function existingId(
  document: DocumentDetail,
  type: ProvisionDetail["type"],
  identifier: string | null,
  fallback: string,
) {
  return document.provisions.find(
    (provision) => provision.type === type && provision.identifier === identifier,
  )?.id ?? `${document.id}-display-${fallback}`;
}

function tailProvisions(document: DocumentDetail, tail: string, startOrder: number) {
  const normalized = normalizeText(tail);
  if (!normalized) return [];

  const starts = attachmentStarts(normalized, 0);
  const signatureText = normalizeText(normalized.slice(0, starts[0]?.index ?? normalized.length));
  const provisions: ProvisionDetail[] = [];

  if (signatureText) {
    provisions.push({
      id: existingId(document, "other", "Phần ký và nơi nhận", "signature"),
      type: "other",
      presentation_kind: "signature",
      identifier: "Phần ký và nơi nhận",
      article: null,
      heading: null,
      official_text: signatureText,
      order_index: startOrder,
    });
  }

  const ids = new Set<string>();
  for (const [index, entry] of starts.entries()) {
    const start = entry.index + entry.length;
    const end = starts[index + 1]?.index ?? normalized.length;
    const preferredId = existingId(document, "other", entry.identifier, `${entry.kind}-${index + 1}`);
    const id = ids.has(preferredId) ? `${preferredId}-${index + 1}` : preferredId;
    ids.add(id);
    provisions.push({
      id,
      type: "other",
      presentation_kind: entry.kind,
      identifier: entry.identifier,
      article: null,
      heading: entry.heading ?? null,
      official_text: normalizeText([entry.rest, normalized.slice(start, end)].filter(Boolean).join("\n")),
      order_index: startOrder + (index + 1) * 100,
    });
  }

  return provisions;
}

function headingFromFirstBodyLine(body: string) {
  const lines = body.split("\n").map((line) => line.trim()).filter(Boolean);
  const first = lines[0] ?? "";
  const words = first.split(/\s+/u).filter(Boolean);
  const looksLikeSentence = /[.;:]$/u.test(first) || /\b(?:là|được|quy định|bao gồm|thực hiện|có trách nhiệm|áp dụng|phải|không được)\b/iu.test(first);
  if (lines.length < 2 || first.length > 160 || words.length < 2 || words.length > 14 || looksLikeSentence) {
    return { heading: null, body };
  }
  return {
    heading: first,
    body: normalizeText(lines.slice(1).join("\n")),
  };
}

export function rebuildPresentationProvisions(document: DocumentDetail): ProvisionDetail[] {
  const text = normalizeText(document.official_text);
  const initialArticles = matchesArticles(text);
  if (!text) return document.provisions;

  // An attachment can have its own Điều headings. Locate the first attachment
  // independently, then look for the document's signature only before it.
  const attachment = attachmentStarts(text, 0)[0]?.index;
  const initialArticleStart = initialArticles[0]?.index ?? 0;
  const firstArticleStart = initialArticleStart < (attachment ?? Infinity) ? initialArticleStart : 0;
  const sample = text.slice(firstArticleStart, attachment);
  const signature = signatureStart(sample);
  const boundaries = [signature >= 0 ? firstArticleStart + signature : undefined, attachment]
    .filter((index): index is number => index != null);
  const splitAt = boundaries.length ? Math.min(...boundaries) : -1;
  const mainText = splitAt >= 0 ? normalizeText(text.slice(0, splitAt)) : text;
  const tail = splitAt >= 0 ? text.slice(splitAt) : "";
  const articles = matchesArticles(mainText);
  if (!articles.length) {
    if (splitAt < 0) return document.provisions;
    const main = mainText ? [{
      id: document.provisions[0]?.id ?? `${document.id}-display-content`,
      type: "other" as const,
      identifier: "Nội dung",
      article: null,
      heading: null,
      official_text: mainText,
      order_index: 0,
    }] : [];
    return [...main, ...tailProvisions(document, tail, 100)];
  }

  const provisions: ProvisionDetail[] = [];
  const preamble = normalizeText(mainText.slice(0, articles[0].index ?? 0));
  if (preamble) {
    provisions.push({
      id: existingId(document, "preamble", "Phần mở đầu", "preamble"),
      type: "preamble",
      identifier: "Phần mở đầu",
      article: null,
      heading: null,
      official_text: preamble,
      order_index: 0,
    });
  }

  for (let index = 0; index < articles.length; index += 1) {
    const match = articles[index];
    const headingStart = match.index ?? 0;
    const headingEnd = headingStart + match[0].length;
    const nextStart = articles[index + 1]?.index ?? mainText.length;
    const article = match[1];
    const identifier = `Điều ${article}`;
    const rawBody = normalizeText(mainText.slice(headingEnd, nextStart));
    const inlineHeading = match[2]?.trim() || null;
    const inferred = inlineHeading ? { heading: inlineHeading, body: rawBody } : headingFromFirstBodyLine(rawBody);

    provisions.push({
      id: existingId(document, "article", identifier, `article-${article}`),
      type: "article",
      identifier,
      article,
      heading: inferred.heading,
      official_text: inferred.body,
      order_index: (index + 1) * 100,
    });
  }

  provisions.push(...tailProvisions(document, tail, (articles.length + 1) * 100));
  return provisions;
}

export function prepareDocumentForPresentation(document: DocumentDetail): DocumentDetail {
  const officialText = normalizeText(document.official_text);
  return {
    ...document,
    official_text: officialText,
    verification_notes: null,
    provisions: rebuildPresentationProvisions({ ...document, official_text: officialText }),
  };
}
