import { extractOfficialMetadataFromText } from "./official-document-metadata.ts";
import { legalIdentifier, officialEffectivityFromFields } from "./legal-effectivity.ts";

export const REGISTRY_ORIGINS = ["https://vbpl.moj.gov.vn", "https://vbpl.vn"];

function decodeHtml(value: string) {
  const named: Record<string, string> = { amp: "&", quot: '"', apos: "'", nbsp: " ", lt: "<", gt: ">" };
  return value.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/giu, (match, code: string) => {
    if (!code.startsWith("#")) return named[code.toLowerCase()] ?? match;
    const hexadecimal = code[1].toLowerCase() === "x";
    const point = Number.parseInt(code.slice(hexadecimal ? 2 : 1), hexadecimal ? 16 : 10);
    return point <= 0x10ffff ? String.fromCodePoint(point) : match;
  });
}

function legalMetadataHtmlText(html: string) {
  return decodeHtml(html
    .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/giu, " ")
    .replace(/<\/?(?:p|div|li|td|th|h[1-6]|br)\b[^>]*>/giu, " | ")
    .replace(/<[^>]+>/gu, " "))
    .replace(/\s*\|(?:\s*\|)+\s*/gu, " | ")
    .replace(/\s+/gu, " ").trim();
}

export function registryDetailUrl(href: string, origin = REGISTRY_ORIGINS[0]) {
  try {
    const url = new URL(decodeHtml(href), origin);
    if (!REGISTRY_ORIGINS.includes(url.origin) || !/\/pages\/vbpq-(?:toanvan|thuoctinh|vanbangoc|van-ban-goc|luocdo|vanbanlienquan)\.aspx$/iu.test(url.pathname)) return null;
    const id = [...url.searchParams].find(([key]) => key.toLowerCase() === "itemid")?.[1];
    if (!id || !/^\d+$/u.test(id)) return null;
    url.pathname = url.pathname.replace(/vbpq-[^.]+\.aspx$/iu, "vbpq-thuoctinh.aspx");
    url.search = `?ItemID=${id}`;
    url.hash = "";
    return url.href;
  } catch {
    return null;
  }
}

function hasDocumentIdentity(text: string, number: string) {
  const field = text.match(/(?:^|\|)\s*(?:Số\s*,?\s*ký hiệu|Số văn bản)\s*:?\s*(?:\|\s*)?([^|]{1,75})/iu);
  if (field) return legalIdentifier(field[1]) === legalIdentifier(number);
  const summaryNumber = text.match(/(?:^|\|)\s*(?:Luật|Thông tư|Nghị định|Nghị quyết|Quyết định|Chỉ thị|Pháp lệnh)\s+(?:số\s+)?(\d[^|]{2,60})\s*\|\s*Hiệu lực\s*:/iu)?.[1];
  return legalIdentifier(summaryNumber ?? "") === legalIdentifier(number);
}

export function parseRegistryExactRecord(html: string, number: string, url: string) {
  const detail = registryDetailUrl(url);
  const text = legalMetadataHtmlText(html);
  if (!detail || !hasDocumentIdentity(text, number)) return null;
  const metadata = extractOfficialMetadataFromText(text.replace(/\s*\|\s*/gu, " "), number);
  return {
    ...metadata,
    recordUrl: detail,
    textUrl: detail.replace("vbpq-thuoctinh.aspx", "vbpq-toanvan.aspx"),
    effectivity: officialEffectivityFromFields(text, detail),
  };
}

export function parseOfficialEffectivityPage(html: string, number: string, url: string) {
  const text = legalMetadataHtmlText(html);
  if (!hasDocumentIdentity(text, number)) return null;
  const effectivity = officialEffectivityFromFields(text, url);
  return effectivity.status !== "unknown" || effectivity.endDate ? effectivity : null;
}

export function registryResultUrls(html: string, number: string, origin?: string) {
  const key = legalIdentifier(number);
  const identifier = new RegExp(`(?:^|[^A-Z0-9/.-])${key.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")}(?![A-Z0-9/.-])`, "u");
  const links = new Map<string, boolean>();
  for (const match of html.matchAll(/<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/giu)) {
    const url = registryDetailUrl(match[1], origin);
    if (!url) continue;
    const label = legalMetadataHtmlText(match[2]);
    const exact = identifier.test(label.toUpperCase().replace(/Đ/g, "D").replace(/\s*\/\s*/g, "/"));
    links.set(url, exact || links.get(url) === true);
  }
  return [...links].sort((left, right) => Number(right[1]) - Number(left[1])).slice(0, 3).map(([url]) => url);
}
