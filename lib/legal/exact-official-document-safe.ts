import { extractExactLegalNumber } from "./durable-document-lookup-core.ts";
import { unstable_cache } from "next/cache";
import { discoverOfficialSources } from "./discovery.ts";
import { hasUsableLegalDocumentText, looksLikeGovernmentPortalShell } from "./document-quality.ts";
import { readDurableRevision } from "./durable-document-store.ts";
import { extractDurableLegalSource, type DurableExtractedSource } from "./durable-extraction.ts";
import { fetchDurableLegalBuffer } from "./durable-fetch.ts";
import {
  normalizeDocumentNumber,
  validateDurableLegalText,
  type DurableLegalSource,
} from "./durable-ingestion-types.ts";
import {
  canonicalExactDocumentNumber,
  extractOfficialAttachmentUrls,
} from "./exact-official-document-core.ts";
import {
  discoverExactOfficialSources,
  exactOfficialDocumentResponse,
  loadExactOfficialDocument,
} from "./exact-official-document-resolver.ts";
import { exactQueuedResponse } from "./exact-ingestion-queue.ts";
import { parseLegalHierarchy, slugifyDocument } from "./ingestion.ts";
import { enrichDocumentWithOfficialMetadata } from "./official-document-metadata-fetch.ts";
import { mergeOfficialDocumentMetadata } from "./official-document-metadata.ts";
import {
  discoverPolicyAttachmentSources,
  discoverPolicyFullTextUrls,
  loadPolicyFullTextDocument,
} from "./policy-fulltext.ts";
import { findRecentDocumentByNumber } from "./recent-document-definitions.ts";
import { durableSourceFromDiscovery } from "./recent-tax-discovery-core.ts";
import type { DocumentDetail, OnlineLegalSource, TaxSearchResponse } from "./types.ts";

const CACHE_SECONDS = 24 * 60 * 60;

type ExactOfficialPageOverride = {
  title: string;
  url: string;
  issuedDate: string | null;
  effectiveDate: string | null;
};

const EXACT_OFFICIAL_PAGE_OVERRIDES = new Map<string, ExactOfficialPageOverride>([
  [normalizeDocumentNumber("2551/QĐ-BTC"), {
    title: "Quyết định số 2551/QĐ-BTC đính chính Thông tư số 89/2026/TT-BTC về quản lý thuế",
    url: "https://congbao.chinhphu.vn/van-ban/quyet-dinh-so-2551-qd-btc-470485.htm",
    issuedDate: "2026-09-15",
    effectiveDate: "2026-09-15",
  }],
  [normalizeDocumentNumber("253/2026/NĐ-CP"), {
    title: "Nghị định số 253/2026/NĐ-CP quy định chi tiết một số điều và biện pháp để tổ chức, hướng dẫn thi hành Luật Thuế thu nhập cá nhân",
    url: "https://congbao.chinhphu.vn/van-ban/nghi-dinh-so-253-2026-nd-cp-469959.htm",
    issuedDate: "2026-06-30",
    effectiveDate: "2026-07-01",
  }],
  [normalizeDocumentNumber("254/2026/NĐ-CP"), {
    title: "Nghị định số 254/2026/NĐ-CP quy định chi tiết một số điều và biện pháp để tổ chức, hướng dẫn thi hành Luật Quản lý thuế số 108/2025/QH15 về hóa đơn điện tử, chứng từ điện tử",
    url: "https://congbao.chinhphu.vn/van-ban/nghi-dinh-so-254-2026-nd-cp-469957/66826.htm",
    issuedDate: "2026-06-30",
    effectiveDate: "2026-07-01",
  }],
  [normalizeDocumentNumber("256/2026/NĐ-CP"), {
    title: "Nghị định số 256/2026/NĐ-CP quy định về phù hiệu, cấp hiệu, trang phục và biển hiệu của công chức thuế",
    url: "https://congbao.chinhphu.vn/van-ban/nghi-dinh-so-256-2026-nd-cp-469949/66721.htm",
    issuedDate: "2026-06-30",
    effectiveDate: "2026-07-01",
  }],
  [normalizeDocumentNumber("108/2025/QH15"), {
    title: "Luật số 108/2025/QH15 Luật Quản lý thuế",
    url: "https://congbao.chinhphu.vn/van-ban/luat-so-108-2025-qh15-468670/61635.htm",
    issuedDate: "2025-12-10",
    effectiveDate: "2026-07-01",
  }],
]);

function sourcePriority(url: string) {
  let decoded = url;
  try {
    decoded = decodeURIComponent(url);
  } catch {
    // Keep the encoded URL.
  }
  const value = decoded.toLocaleLowerCase("en");
  if (/congbao\.chinhphu\.vn\/van-ban\//u.test(value)) return -1;
  if (/\.docx(?:$|[?&#])/u.test(value)) return 0;
  if (/\.doc(?:$|[?&#])/u.test(value)) return 1;
  if (/\.pdf(?:$|[?&#])/u.test(value)) return 2;
  if (/\b(?:download|stream|attachment)\b/u.test(value)) return 3;
  if (/xaydungchinhsach\.chinhphu\.vn\//u.test(value)) return 4;
  return 5;
}

function normalizedMention(value: string) {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/gi, "d")
    .toLocaleLowerCase("vi");
}

function containsExactNumber(value: string, number: string) {
  const expected = normalizeDocumentNumber(number);
  const candidates = value.match(
    /\b\d{1,4}\s*\/\s*20\d{2}\s*\/\s*(?:NĐ-CP|ND-CP|TT-[A-ZĐ0-9-]+|NQ-[A-ZĐ0-9-]+|QĐ-[A-ZĐa-z0-9-]+|QD-[A-Za-z0-9-]+|QH\d*|UBTVQH\d*)\b/giu,
  ) ?? [];
  if (candidates.some((candidate) => normalizeDocumentNumber(candidate) === expected)) return true;
  const normalized = normalizedMention(value).replace(/[^a-z0-9]+/g, "-");
  const slug = normalizedMention(number).replace(/[^a-z0-9]+/g, "-");
  return normalized.includes(slug);
}

function exactLegacySources(number: string, sources: OnlineLegalSource[]) {
  return sources
    .filter((source) =>
      Boolean(source.url) &&
      (source.document_number
        ? normalizeDocumentNumber(source.document_number) === normalizeDocumentNumber(number)
        : containsExactNumber(`${source.title} ${source.url}`, number)),
    )
    .map((source) => durableSourceFromDiscovery(number, source));
}

function inferType(number: string) {
  if (/\/NĐ-CP$/iu.test(number)) return "Nghị định";
  if (/\/TT-/iu.test(number)) return "Thông tư";
  if (/\/NQ-/iu.test(number)) return "Nghị quyết";
  if (/\/QĐ-/iu.test(number)) return "Quyết định";
  if (/\/(?:QH|UBTVQH)\d*$/iu.test(number)) return "Luật";
  return "Văn bản pháp luật";
}

function inferIssuer(number: string) {
  if (/(?:TT|QĐ)-BTC$/iu.test(number)) return "Bộ Tài chính";
  if (/NĐ-CP$/iu.test(number) || /NQ-CP$/iu.test(number)) return "Chính phủ";
  if (/QĐ-TTg$/iu.test(number)) return "Thủ tướng Chính phủ";
  if (/\/(?:QH|UBTVQH)\d*$/iu.test(number)) return "Quốc hội";
  return "";
}

function officialPageOverrides(number: string): DurableLegalSource[] {
  const override = EXACT_OFFICIAL_PAGE_OVERRIDES.get(normalizeDocumentNumber(number));
  if (!override) return [];
  return [{
    number,
    title: override.title,
    type: inferType(number),
    issuer: inferIssuer(number),
    issuedDate: override.issuedDate,
    effectiveDate: override.effectiveDate,
    officialPageUrl: override.url,
    sourceUrl: override.url,
    sourceLabel: "Công báo điện tử Chính phủ",
  }];
}

async function expandOfficialPageOverrides(sources: DurableLegalSource[]) {
  const expanded: DurableLegalSource[] = [];
  for (const source of sources) {
    expanded.push(source);
    try {
      const fetched = await fetchDurableLegalBuffer(source.sourceUrl, 0, AbortSignal.timeout(5_000));
      const mimeType = fetched.response.headers.get("content-type")?.toLocaleLowerCase("en") ?? "";
      if (!mimeType.includes("html") && !/\.html?$/iu.test(new URL(fetched.url).pathname)) continue;
      const html = fetched.buffer.toString("utf8");
      const attachments = extractOfficialAttachmentUrls(html, fetched.url);
      expanded.push(...attachments.map((sourceUrl) => ({ ...source, sourceUrl })));
    } catch {
      // Keep the reviewed page itself and let other discovery layers continue.
    }
  }
  return expanded;
}

export async function discoverExactOfficialSourcesSafe(number: string) {
  const [primary, discoveries, articleUrls, attachments, overrides] = await Promise.all([
    discoverExactOfficialSources(number).catch(() => []),
    Promise.all([
      discoverOfficialSources(number).catch(() => ({ sources: [], warnings: [] })),
      discoverOfficialSources(`toàn văn ${number}`).catch(() => ({ sources: [], warnings: [] })),
    ]),
    discoverPolicyFullTextUrls(number),
    discoverPolicyAttachmentSources(number),
    expandOfficialPageOverrides(officialPageOverrides(number)),
  ]);
  const legacy = discoveries.flatMap((result) => exactLegacySources(number, result.sources));
  const articleSources: DurableLegalSource[] = articleUrls.map((url) => ({
    number,
    title: `Toàn văn ${number}`,
    type: inferType(number),
    issuer: inferIssuer(number),
    issuedDate: null,
    effectiveDate: null,
    officialPageUrl: url,
    sourceUrl: url,
    sourceLabel: "Cổng Thông tin điện tử Chính phủ",
  }));
  const seen = new Set<string>();
  return [...overrides, ...primary, ...attachments, ...legacy, ...articleSources]
    .filter((source) => {
      if (!source.sourceUrl || seen.has(source.sourceUrl)) return false;
      seen.add(source.sourceUrl);
      return true;
    })
    .sort((left, right) => sourcePriority(left.sourceUrl) - sourcePriority(right.sourceUrl));
}

function inferStatus(effectiveDate: string | null) {
  if (!effectiveDate) return "unknown" as const;
  return effectiveDate > new Date().toISOString().slice(0, 10) ? "upcoming" as const : "effective" as const;
}

function buildDocument(source: DurableLegalSource, extracted: DurableExtractedSource): DocumentDetail {
  const provisions = parseLegalHierarchy(extracted.officialText).map((provision, index) => ({
    id: `${slugifyDocument(source.number)}-${index}`,
    type: provision.provisionType,
    identifier: provision.identifier,
    article: provision.article,
    heading: provision.heading,
    official_text: provision.officialText,
    order_index: provision.orderIndex,
  }));
  return {
    id: slugifyDocument(`${source.number}-${source.sourceUrl}`),
    number: source.number,
    title: source.title,
    type: source.type,
    issuer: source.issuer || "Đang đối chiếu",
    issued_date: source.issuedDate,
    effective_date: source.effectiveDate,
    status: inferStatus(source.effectiveDate),
    source_url: source.officialPageUrl || source.sourceUrl,
    source_label: source.sourceLabel,
    last_verified_at: new Date().toISOString(),
    extraction_method: extracted.extractionMethod,
    quality_score: extracted.qualityScore,
    verification_notes: null,
    official_text: extracted.officialText,
    provisions,
  };
}

function articleCount(document: DocumentDetail) {
  return document.provisions.filter((provision) => provision.type === "article").length;
}

function chapterCount(document: DocumentDetail) {
  return document.provisions.filter((provision) => provision.type === "chapter").length;
}

function isCompleteExactDocument(document: DocumentDetail) {
  return articleCount(document) >= 1 && document.official_text.length >= 800;
}

function documentCompletenessScore(document: DocumentDetail) {
  return articleCount(document) * 1_000_000 + chapterCount(document) * 100_000 + Math.min(document.official_text.length, 99_999);
}

async function loadAcceptedDurableDocument(number: string) {
  const revision = await readDurableRevision(number);
  const document = revision?.document ?? null;
  if (!revision?.validation.accepted || !document) return null;
  if (normalizeDocumentNumber(document.number) !== normalizeDocumentNumber(number)) return null;
  if (looksLikeGovernmentPortalShell(document.official_text)) return null;
  if (!hasUsableLegalDocumentText(document.official_text, number)) return null;
  if (!isCompleteExactDocument(document)) return null;
  return document;
}

async function loadRecentVerifiedExactDocument(number: string): Promise<DocumentDetail | null> {
  if (!findRecentDocumentByNumber(number)) return null;
  const { loadRecentVerifiedDocument } = await import("./recent-verified-documents.ts");
  return loadRecentVerifiedDocument(number);
}

async function loadFromDiscoveredSources(number: string) {
  const sources = await discoverExactOfficialSourcesSafe(number);
  const documents: DocumentDetail[] = [];
  const signal = AbortSignal.timeout(9_000);
  for (const source of sources.slice(0, 8)) {
    if (signal.aborted) break;
    try {
      const extracted = await extractDurableLegalSource(source.sourceUrl, AbortSignal.any([signal, AbortSignal.timeout(3_500)]));
      if (extracted.requiresOcr || looksLikeGovernmentPortalShell(extracted.officialText)) continue;
      const identifier = extracted.officialText.slice(0, 2_000).match(/(?:^|\n)\s*Số\s*:\s*([^\n]{1,100})/iu)?.[1];
      const ownNumber = identifier ? extractExactLegalNumber(identifier) : null;
      if (ownNumber && normalizeDocumentNumber(ownNumber) !== normalizeDocumentNumber(number)) continue;
      const validation = validateDurableLegalText({
        expectedNumber: source.number,
        issuedDate: source.issuedDate,
        text: extracted.officialText,
        extractionMethod: extracted.extractionMethod,
        qualityScore: extracted.qualityScore,
      });
      if (!validation.accepted || !hasUsableLegalDocumentText(extracted.officialText, source.number)) continue;
      const document = buildDocument(source, extracted);
      if (isCompleteExactDocument(document)) documents.push(document);
    } catch {
      // Continue to the next exact official source.
    }
  }
  return documents.sort((left, right) => documentCompletenessScore(right) - documentCompletenessScore(left))[0] ?? null;
}

async function loadSafeUncached(number: string) {
  const [durable, recent] = await Promise.all([
    loadAcceptedDurableDocument(number).catch(() => null),
    loadRecentVerifiedExactDocument(number).catch(() => null),
  ]);
  const stored = durable ?? recent;
  if (stored) return mergeOfficialDocumentMetadata(stored, [durable, recent].filter((entry): entry is DocumentDetail => entry !== null));

  const [primary, policyArticle] = await Promise.all([
    loadExactOfficialDocument(number).catch(() => null),
    loadPolicyFullTextDocument(number).catch(() => null),
  ]);
  const candidates = [primary, policyArticle]
    .filter((value): value is DocumentDetail => value !== null)
    .filter(isCompleteExactDocument)
    .sort((left, right) => documentCompletenessScore(right) - documentCompletenessScore(left));
  const content = candidates[0] ?? await loadFromDiscoveredSources(number).catch(() => null);
  if (!content) return null;
  const merged = mergeOfficialDocumentMetadata(content, candidates);
  return enrichDocumentWithOfficialMetadata(merged);
}

class ExactDocumentUnavailable extends Error {}

const loadSafeCached = unstable_cache(
  async (number: string) => {
    const document = await loadSafeUncached(number);
    if (!document) throw new ExactDocumentUnavailable();
    return document;
  },
  ["thue-ro-exact-official-document-safe-v14"],
  { revalidate: CACHE_SECONDS, tags: ["official-legal-documents"] },
);

function incrementalCacheUnavailable(error: unknown) {
  return error instanceof Error && /incrementalcache\s+missing/iu.test(error.message);
}

export async function loadExactOfficialDocumentSafe(number: string) {
  const normalized = number.replace(/ND-CP/giu, "NĐ-CP").replace(/QD-/giu, "QĐ-");
  try {
    return await loadSafeCached(normalized);
  } catch (error) {
    if (error instanceof ExactDocumentUnavailable) return null;
    if (!incrementalCacheUnavailable(error)) throw error;
    return loadSafeUncached(normalized);
  }
}

export async function exactOfficialDocumentResponseSafe(query: string): Promise<TaxSearchResponse | null> {
  const number = canonicalExactDocumentNumber(query);
  if (!number) return null;

  const document = await loadExactOfficialDocumentSafe(number);
  if (document) {
    return {
      query_normalized: normalizeDocumentNumber(number),
      query_kind: "document",
      direct_answer: `Đã tìm thấy ${document.number}.`,
      document,
      candidates: [],
      warnings: [],
      confidence: 0.99,
      retrieved_at: new Date().toISOString(),
    };
  }

  const policyAttachments = await discoverPolicyAttachmentSources(number).catch(() => []);
  const preferred = policyAttachments[0];
  if (preferred) {
    return exactQueuedResponse(query, preferred, [
      `${number}: nguồn chính thức là bản scan; bài giới thiệu HTML không được dùng thay cho toàn văn.`,
    ]);
  }
  const found = await exactOfficialDocumentResponse(query);
  if (found) return found;
  const officialPage = officialPageOverrides(number)[0];
  if (!officialPage) return null;
  return {
    query_normalized: normalizeDocumentNumber(number),
    query_kind: "document",
    direct_answer: `Đã xác định ${number}. Em có thể đọc bản công bố chính thức từ liên kết bên dưới.`,
    document: null,
    candidates: [{
      id: number, number, title: officialPage.title, type: officialPage.type, issuer: officialPage.issuer,
      issued_date: officialPage.issuedDate, source_url: officialPage.officialPageUrl,
      source_label: officialPage.sourceLabel, action_url: officialPage.officialPageUrl,
    }],
    warnings: [], confidence: 0.95, retrieved_at: new Date().toISOString(),
  };
}
