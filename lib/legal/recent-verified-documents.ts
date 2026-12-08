import { reviewedPublicationSources } from "./reviewed-publications.ts";
import { canonicalExactDocumentNumber } from "./exact-official-document-core.ts";
import { unstable_cache } from "next/cache";
import { resolveCurrentTaxDocumentNumber } from "./current-tax-document-alias.ts";
import { hasUsableLegalDocumentText, looksLikeGovernmentPortalShell } from "./document-quality.ts";
import { durableDocumentResponse } from "./durable-document-lookup.ts";
import {
  exactOfficialDocumentResponseSafe,
  loadExactOfficialDocumentSafe,
} from "./exact-official-document-safe.ts";
import { extractFromFile, parseLegalHierarchy, slugifyDocument } from "./ingestion.ts";
import { extractLegacyWordText } from "./legacy-word-extraction.ts";
import {
  findRecentDocumentByNumber,
  findRecentDocumentForQuery,
  type RecentDocumentDefinition,
  type RecentDocumentDownload,
} from "./recent-document-definitions.ts";
import type { DocumentDetail, SearchCandidate, TaxSearchResponse } from "./types.ts";

const MAX_SOURCE_BYTES = 18_000_000;

function normalizeIdentifier(value: string) {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/gi, "d")
    .replace(/\s+/g, "")
    .toLocaleLowerCase("vi");
}

function downloadPriority(download: RecentDocumentDownload) {
  const value = `${download.mimeType} ${download.fileName}`.toLocaleLowerCase("en");
  if (value.includes("wordprocessingml") || value.endsWith(".docx")) return 0;
  if (value.includes("msword") || value.endsWith(".doc")) return 1;
  if (value.includes("html") || value.endsWith(".html") || value.endsWith(".htm")) return 2;
  if (value.includes("pdf") || value.endsWith(".pdf")) return 3;
  return 4;
}

function trimMirroredText(value: string, download: RecentDocumentDownload) {
  let text = value.trim();
  if (download.textStartMarker) {
    const start = text.indexOf(download.textStartMarker);
    if (start < 0) throw new Error(`Không tìm thấy điểm bắt đầu ${download.textStartMarker} trong nguồn toàn văn.`);
    text = text.slice(start);
  }
  if (download.textEndMarker) {
    const end = text.indexOf(download.textEndMarker);
    if (end < 0) throw new Error(`Không tìm thấy điểm kết thúc ${download.textEndMarker} trong nguồn toàn văn.`);
    text = text.slice(0, end);
  }
  return text.trim();
}

async function fetchDownload(download: RecentDocumentDownload) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 22_000);
  try {
    const response = await fetch(download.url, {
      cache: "no-store",
      signal: controller.signal,
      headers: {
        "user-agent": "Mozilla/5.0 Chrome/131 Safari/537.36",
        accept: `${download.mimeType},*/*`,
        referer: download.referer,
      },
    });
    if (!response.ok) throw new Error(`Nguồn toàn văn trả lỗi ${response.status}.`);
    const buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.byteLength < 2_000 || buffer.byteLength > MAX_SOURCE_BYTES) {
      throw new Error("Tệp toàn văn không hợp lệ hoặc vượt giới hạn xử lý.");
    }
    return buffer;
  } finally {
    clearTimeout(timer);
  }
}

async function extractDownload(
  download: RecentDocumentDownload,
  minimumTextLength: number,
  expectedNumber: string | null,
) {
  const buffer = await fetchDownload(download);
  const file = new File([new Uint8Array(buffer)], download.fileName, { type: download.mimeType });
  const extracted = await extractFromFile(file);
  const isLegacyWord =
    download.mimeType.toLocaleLowerCase("en").includes("msword") ||
    download.fileName.toLocaleLowerCase("en").endsWith(".doc");
  let officialText: string;
  if (isLegacyWord) {
    const legacy = await extractLegacyWordText(buffer);
    officialText = trimMirroredText(legacy.text, download);
    extracted.officialText = officialText;
    extracted.metadata = {
      ...extracted.metadata,
      bodyCharacters: legacy.bodyCharacters,
      textboxCharacters: legacy.textboxCharacters,
      legacyWordTextboxesIncluded: true,
    };
  } else {
    officialText = trimMirroredText(extracted.officialText, download);
  }

  if (extracted.requiresOcr) {
    throw new Error("Tệp PDF là bản scan và OCR chưa tạo được lớp chữ đạt yêu cầu.");
  }
  if (officialText.length < minimumTextLength) {
    throw new Error("Tệp nguồn chưa chứa đủ nội dung chữ để hiển thị toàn văn.");
  }
  if (looksLikeGovernmentPortalShell(officialText)) {
    throw new Error("Nguồn trả phần giao diện trang thay cho toàn văn pháp luật.");
  }
  if (expectedNumber && !hasUsableLegalDocumentText(officialText, expectedNumber)) {
    throw new Error("Nội dung trích xuất không khớp cấu trúc hoặc số hiệu văn bản cần tìm.");
  }

  return { extracted, officialText, download };
}

async function extractVerifiedDocument(definition: RecentDocumentDefinition) {
  if (!definition.downloads.length) {
    throw new Error(
      definition.fullTextUnavailableReason ??
        "Nguồn chính thức chưa cung cấp tệp có lớp chữ đạt yêu cầu.",
    );
  }

  let primary: Awaited<ReturnType<typeof extractDownload>> | null = null;
  let lastError: Error | null = null;
  const downloads = [...definition.downloads].sort(
    (left, right) => downloadPriority(left) - downloadPriority(right),
  );

  for (const download of downloads) {
    try {
      primary = await extractDownload(download, definition.minimumTextLength, definition.number);
      break;
    } catch (error) {
      lastError = error instanceof Error ? error : new Error("Không tải được tệp toàn văn.");
      console.warn("[recent-verified-source-rejected]", JSON.stringify({
        number: definition.number,
        fileName: download.fileName,
        mimeType: download.mimeType,
        reason: lastError.message,
      }));
    }
  }

  if (!primary) throw lastError ?? new Error("Không tải được tệp toàn văn.");

  const attachments: Awaited<ReturnType<typeof extractDownload>>[] = [];
  for (const attachment of definition.attachments ?? []) {
    try {
      attachments.push(await extractDownload(attachment, 200, null));
    } catch (error) {
      const reason = error instanceof Error ? error.message : "Không tải được tệp phụ lục.";
      console.warn("[recent-verified-attachment-rejected]", JSON.stringify({
        number: definition.number,
        fileName: attachment.fileName,
        mimeType: attachment.mimeType,
        reason,
      }));
      throw new Error(`${attachment.label}: ${reason}`);
    }
  }

  const officialText = [
    primary.officialText,
    ...attachments.map((attachment) => `PHỤ LỤC KÈM THEO\n${attachment.officialText}`),
  ].join("\n\n").trim();

  return {
    extracted: primary.extracted,
    officialText,
    download: primary.download,
    attachments,
  };
}

function buildDocument(
  definition: RecentDocumentDefinition,
  extracted: Awaited<ReturnType<typeof extractVerifiedDocument>>["extracted"],
  officialText: string,
  download: RecentDocumentDownload,
  attachments: Awaited<ReturnType<typeof extractVerifiedDocument>>["attachments"],
): DocumentDetail {
  const provisions = parseLegalHierarchy(officialText).map((provision, index) => ({
    id: `${slugifyDocument(definition.number)}-${index}`,
    type: provision.provisionType,
    identifier: provision.identifier,
    article: provision.article,
    heading: provision.heading,
    official_text: provision.officialText,
    order_index: provision.orderIndex,
  }));
  const methods = Array.from(new Set([
    extracted.extractionMethod,
    ...attachments.map((attachment) => attachment.extracted.extractionMethod),
  ]));
  const scores = [
    extracted.qualityScore,
    ...attachments.map((attachment) => attachment.extracted.qualityScore),
  ];
  const sourceLabels = [download.label, ...attachments.map((attachment) => attachment.download.label)];

  return {
    id: slugifyDocument(`${definition.number}-bo-tai-chinh`),
    number: definition.number,
    title: definition.title,
    type: "Thông tư",
    issuer: "Bộ Tài chính",
    issued_date: definition.issuedDate,
    effective_date: definition.effectiveDate,
    status: "effective",
    source_url: definition.officialPage,
    source_label: "Cổng Thông tin điện tử Chính phủ",
    last_verified_at: new Date().toISOString(),
    extraction_method: methods.join("+"),
    quality_score: Math.min(...scores),
    verification_notes:
      `${sourceLabels.join("; ")}. Số hiệu, cơ quan ban hành, ngày ban hành, ngày hiệu lực và trích yếu được đối chiếu với trang công bố chính thức.`,
    official_text: officialText,
    provisions,
  };
}

async function loadUncachedRecentDocument(number: string): Promise<DocumentDetail> {
  const definition = findRecentDocumentByNumber(number);
  if (!definition) throw new Error("Văn bản chưa có trong danh sách đối chiếu gần đây.");
  const { extracted, officialText, download, attachments } = await extractVerifiedDocument(definition);
  return buildDocument(definition, extracted, officialText, download, attachments);
}

const loadCachedRecentDocument = unstable_cache(
  loadUncachedRecentDocument,
  ["thue-ro-recent-verified-documents-v7"],
  { revalidate: 24 * 60 * 60 },
);

function incrementalCacheUnavailable(error: unknown) {
  return error instanceof Error && /incrementalcache\s+missing/iu.test(error.message);
}

async function loadRecentDocument(number: string) {
  try {
    return await loadCachedRecentDocument(number);
  } catch (error) {
    if (!incrementalCacheUnavailable(error)) throw error;
    return loadUncachedRecentDocument(number);
  }
}

export function recentVerifiedCandidate(number: string): SearchCandidate | null {
  const definition = findRecentDocumentByNumber(number);
  if (!definition) return null;
  return {
    id: `recent-${slugifyDocument(definition.number)}`,
    number: definition.number,
    title: `Thông tư số ${definition.number}: ${definition.title}`,
    type: "Thông tư",
    issuer: "Bộ Tài chính",
    issued_date: definition.issuedDate,
    source_url: definition.officialPage,
    source_label: "Cổng Thông tin điện tử Chính phủ",
    action_url: definition.officialPage,
    action_label: "Mở nguồn công bố →",
  };
}

export async function loadRecentVerifiedDocument(number: string) {
  const definition = findRecentDocumentByNumber(number);
  if (definition?.preferCuratedSource) {
    try {
      return await loadRecentDocument(definition.number);
    } catch {
      const durable = await durableDocumentResponse(number);
      if (durable?.document) return durable.document;
      throw new Error("Không tải được nguồn chữ đã đối chiếu và chưa có revision bền vững đạt yêu cầu.");
    }
  }

  const durable = await durableDocumentResponse(number);
  if (durable?.document) return durable.document;
  if (definition) return loadRecentDocument(definition.number);
  return loadExactOfficialDocumentSafe(number);
}

function curatedResponse(
  definition: RecentDocumentDefinition,
  document: DocumentDetail,
  durable: TaxSearchResponse | null,
): TaxSearchResponse {
  const mirrored = document.verification_notes?.includes("công bố lại") ?? false;
  const fallbackWarning = durable && !durable.document
    ? "Bản nhập nền gần nhất chưa hoàn chỉnh; hệ thống đã tự chuyển sang nguồn DOCX/DOC/HTML có lớp chữ, đồng thời giữ liên kết công bố chính thức để đối chiếu."
    : null;
  return {
    query_normalized: normalizeIdentifier(definition.number),
    query_kind: "document",
    direct_answer: `Đã tìm thấy ${definition.number}.`,
    document,
    candidates: [],
    warnings: Array.from(new Set([
      fallbackWarning,
      mirrored ? "Lớp chữ được đọc từ bản công bố lại và đã đối chiếu các thuộc tính với trang công bố chính thức." : null,
    ].filter((value): value is string => Boolean(value)))),
    confidence: mirrored ? 0.94 : 0.99,
    retrieved_at: new Date().toISOString(),
  };
}

export async function recentVerifiedDocumentResponse(query: string): Promise<TaxSearchResponse | null> {
  const resolvedNumber = resolveCurrentTaxDocumentNumber(query);
  const lookupQuery = resolvedNumber ?? query;
  const definition = resolvedNumber
    ? findRecentDocumentByNumber(resolvedNumber)
    : findRecentDocumentForQuery(query);
  const durable = await durableDocumentResponse(lookupQuery);

  if (durable?.document && !definition?.preferCuratedSource) return durable;

  if (definition) {
    try {
      const document = await loadRecentDocument(definition.number);
      return curatedResponse(definition, document, durable);
    } catch (error) {
      if (durable) return durable;
      const candidate = recentVerifiedCandidate(definition.number);
      return {
        query_normalized: normalizeIdentifier(definition.number),
        query_kind: "document",
        direct_answer:
          `Đã tìm thấy đúng ${definition.number} do Bộ Tài chính ban hành. ` +
          "Toàn văn chưa được hiển thị vì nguồn hiện chưa có lớp chữ đạt yêu cầu; hệ thống giữ liên kết công bố chính thức để em mở và đối chiếu.",
        document: null,
        candidates: candidate ? [candidate] : [],
        warnings: [error instanceof Error ? error.message : "Không tải được tệp toàn văn."],
        confidence: 0.92,
        retrieved_at: new Date().toISOString(),
      };
    }
  }

  const number = canonicalExactDocumentNumber(lookupQuery);
  if (durable && (!number || !reviewedPublicationSources(number).length)) return durable;
  return (await exactOfficialDocumentResponseSafe(lookupQuery)) ?? durable;
}
