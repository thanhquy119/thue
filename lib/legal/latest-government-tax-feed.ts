import { legalIdentifier } from "./legal-effectivity.ts";
import { extractExactLegalNumber } from "./durable-document-lookup-core.ts";
import { createHash } from "node:crypto";
import type { DurableLegalSource } from "./durable-ingestion-types.ts";
import {
  extractOfficialMetadataFromText,
  parseOfficialDate,
} from "./official-document-metadata.ts";

const LATEST_GOVERNMENT_DOCUMENTS_URL =
  "https://vanban.chinhphu.vn/he-thong-van-ban?classid=1&mode=1&orggroupid=2";
const LATEST_GAZETTE_URLS = [
  "https://congbao.chinhphu.vn/van-ban-dang-cong-bao.htm",
  "https://congbao.chinhphu.vn/van-ban-dang-cong-bao/bo-tai-chinh-c10.htm",
];
const TAX_TOPIC =
  /(?:thuế|hóa đơn|lệ phí|phí|hải quan|quản lý thuế|đăng ký thuế|mã số thuế|giao dịch liên kết|chống rửa tiền|trao đổi thông tin theo yêu cầu về thuế)/iu;

function decodeHtml(value: string) {
  const named: Record<string, string> = {
    amp: "&",
    lt: "<",
    gt: ">",
    quot: '"',
    apos: "'",
    nbsp: " ",
  };
  return value.replace(/&(#x?[0-9a-f]+|[a-z]+);/giu, (_match, entity: string) => {
    if (entity.startsWith("#x")) return String.fromCodePoint(Number.parseInt(entity.slice(2), 16));
    if (entity.startsWith("#")) return String.fromCodePoint(Number.parseInt(entity.slice(1), 10));
    return named[entity.toLocaleLowerCase("en")] ?? `&${entity};`;
  });
}

function stripTags(value: string) {
  return decodeHtml(
    value
      .replace(/<script\b[^>]*>[\s\S]*?<\/script>/giu, " ")
      .replace(/<style\b[^>]*>[\s\S]*?<\/style>/giu, " ")
      .replace(/<[^>]+>/gu, " "),
  )
    .replace(/\s+/gu, " ")
    .trim();
}

function inferFirstDate(value: string) {
  const match = value.match(/\b\d{1,2}[/.\-]\d{1,2}[/.\-]20\d{2}\b/u);
  return match ? parseOfficialDate(match[0]) : null;
}

export function governmentNumberType(number: string, fallback?: string) {
  if (/\/N[ĐD]-CP$/iu.test(number)) return "Nghị định";
  if (/\/TT-/iu.test(number)) return "Thông tư";
  if (/\/NQ-/iu.test(number)) return "Nghị quyết";
  if (/\/Q[ĐD]-/iu.test(number)) return "Quyết định";
  if (/\/VBHN-/iu.test(number)) return "Văn bản hợp nhất";
  if (fallback) return fallback;
  if (/\/(?:CV-|CT|TCT)/iu.test(number)) return "Công văn";
  if (/\/(?:QH\d*|UBTVQH\d*)$/iu.test(number)) return "Luật";
  return "Văn bản pháp luật";
}

export function governmentNumberIssuer(number: string) {
  if (/\/(?:TT|QĐ|CV)-BTC$/iu.test(number)) return "Bộ Tài chính";
  if (/\/(?:N[ĐD]-CP|NQ-CP)$/iu.test(number)) return "Chính phủ";
  if (/\/Q[ĐD]-TTg$/iu.test(number)) return "Thủ tướng Chính phủ";
  if (/\/VBHN-VPQH$/iu.test(number)) return "Văn phòng Quốc hội";
  if (/\/(?:NQ-)?UBTVQH\d*$/iu.test(number)) return "Ủy ban Thường vụ Quốc hội";
  if (/\/(?:NQ-)?QH\d*$/iu.test(number)) return "Quốc hội";
  return "";
}

export function governmentResultRow(html: string, position: number) {
  const rowStart = html.lastIndexOf("<tr", position);
  const rowEnd = html.indexOf("</tr>", position);
  const divStart = html.lastIndexOf("<div", position);
  const divEnd = html.indexOf("</div>", position);
  const [start, end] = rowStart >= 0 && rowEnd > position && html.lastIndexOf("</tr>", position) < rowStart
    ? [rowStart, rowEnd] : [divStart, divEnd];
  if (start < 0 || end <= position || end - start > 12_000) return "";
  const row = html.slice(start, end);
  const references = new Set([...row.matchAll(/(?:docid|docId)=(\d+)/giu)].map((match) => match[1]));
  return references.size === 1 ? stripTags(row) : "";
}

export function governmentResultTitle(row: string, anchor: string, number: string) {
  const summary = row.replace(number, "").replace(/^\s*(?:\d{1,2}[/.-]\d{1,2}[/.-]\d{4}\s*)?/u, "").trim();
  const numericAnchor = anchor.replace(number, "").replace(/[\d/.-]+/gu, "").trim();
  if (!numericAnchor && /\p{L}{3,}/u.test(summary)) return summary;
  return anchor || `Văn bản số ${number}`;
}

export function parseLatestGovernmentTaxDocuments(
  html: string,
  baseUrl = LATEST_GOVERNMENT_DOCUMENTS_URL,
): DurableLegalSource[] {
  const documents: DurableLegalSource[] = [];
  const seen = new Set<string>();

  for (const match of html.matchAll(
    /<a\b[^>]*href=["']([^"']*(?:docid|docId)=\d+[^"']*)["'][^>]*>([\s\S]*?)<\/a>/giu,
  )) {
    let officialPageUrl: string;
    try {
      officialPageUrl = new URL(decodeHtml(match[1]), baseUrl).toString();
      if (new URL(officialPageUrl).origin !== "https://vanban.chinhphu.vn") continue;
    } catch {
      continue;
    }

    const position = match.index ?? 0;
    const row = governmentResultRow(html, position);
    const anchor = stripTags(match[2]);
    const number = extractExactLegalNumber(anchor) ?? extractExactLegalNumber(row);
    if (!number || seen.has(number) || !TAX_TOPIC.test(`${anchor} ${row}`)) continue;

    seen.add(number);
    const type = governmentNumberType(number);
    const officialMetadata = extractOfficialMetadataFromText(row, number);
    const title = officialMetadata.title || governmentResultTitle(row, anchor, number);

    documents.push({
      number,
      title,
      type,
      issuer: governmentNumberIssuer(number),
      issuedDate: officialMetadata.issuedDate ?? inferFirstDate(row),
      effectiveDate: officialMetadata.effectiveDate,
      officialPageUrl,
      sourceUrl: officialPageUrl,
      sourceLabel: "Danh sách văn bản mới nhất của Chính phủ",
    });
  }

  return documents.slice(0, 20);
}

export function parseLatestGazetteTaxDocuments(html: string, baseUrl: string, expectedNumber?: string): DurableLegalSource[] {
  const matches = [...html.matchAll(/<a\b[^>]*href=["']([^"']*\/van-ban\/[^"']+\.htm)["'][^>]*>([\s\S]*?)<\/a>/giu)];
  const documents: DurableLegalSource[] = [];
  const seen = new Set<string>();
  for (const [index, match] of matches.entries()) {
    const title = stripTags(match[2]);
    const number = extractExactLegalNumber(title);
    if (!number || seen.has(number)) continue;
    if (expectedNumber ? legalIdentifier(number) !== legalIdentifier(expectedNumber) : !TAX_TOPIC.test(title)) continue;
    const url = URL.parse(decodeHtml(match[1]), baseUrl);
    if (!url || url.origin !== "https://congbao.chinhphu.vn") continue;
    const position = (match.index ?? 0) + match[0].length;
    const fields = stripTags(html.slice(position, Math.min(matches[index + 1]?.index ?? html.length, position + 2_500)));
    const attributes = extractOfficialMetadataFromText(fields, number);
    if (!attributes.issuedDate && !expectedNumber) continue;
    seen.add(number);
    documents.push({
      number,
      title,
      type: governmentNumberType(number),
      issuer: governmentNumberIssuer(number),
      issuedDate: attributes.issuedDate,
      effectiveDate: attributes.effectiveDate,
      officialPageUrl: url.href,
      sourceUrl: url.href,
      sourceLabel: "Công báo điện tử Chính phủ",
    });
  }
  return documents;
}

async function latestPublicationHtml(url: string) {
  const response = await fetch(url, {
    cache: "no-store",
    signal: AbortSignal.timeout(7_000),
    headers: { "user-agent": "ThueRoLegalDiscovery/1.1", "accept-language": "vi-VN,vi;q=0.9" },
  });
  if (!response.ok) throw new Error(`Danh sách văn bản trả HTTP ${response.status}.`);
  return response.text();
}

export async function discoverLatestGovernmentTaxDocuments() {
  const settled = await Promise.allSettled([
    latestPublicationHtml(LATEST_GOVERNMENT_DOCUMENTS_URL).then((html) => parseLatestGovernmentTaxDocuments(html)),
    ...LATEST_GAZETTE_URLS.map(async (url) => parseLatestGazetteTaxDocuments(await latestPublicationHtml(url), url)),
  ]);
  return settled.flatMap((result) => result.status === "fulfilled" ? result.value : []);
}

export async function findExactGovernmentPublication(number: string) {
  const results = await Promise.allSettled([
    latestPublicationHtml(LATEST_GOVERNMENT_DOCUMENTS_URL).then((html) =>
      parseLatestGovernmentTaxDocuments(html).filter((document) => legalIdentifier(document.number) === legalIdentifier(number))),
    ...LATEST_GAZETTE_URLS.map(async (url) => parseLatestGazetteTaxDocuments(await latestPublicationHtml(url), url, number)),
  ]);
  return results.flatMap((result) => result.status === "fulfilled" ? result.value : []);
}

export function latestGovernmentDocumentFingerprint(documents: DurableLegalSource[]) {
  return createHash("sha256")
    .update(documents.map((document) => document.number).sort().join("\n"))
    .digest("hex");
}
