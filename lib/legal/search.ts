import { extractExactLegalNumber } from "./durable-document-lookup-core.ts";
import { currentLawDocuments } from "./current-law-safety.ts";
import { inactiveLegalStatus, knownInactiveLegalNumber, legalIdentifier, vietnamLegalDate } from "./legal-effectivity.ts";
import { checkDocumentEffectivity } from "./official-effectivity-fetch.ts";
import { inferEffectiveDateFromLegalText, parseOfficialDate } from "./official-document-metadata.ts";
import { hasUsableLegalDocumentText, looksLikeGovernmentPortalShell } from "./document-quality.ts";
import { governmentNumberIssuer, governmentNumberType } from "./latest-government-tax-feed";
import { unstable_cache } from "next/cache";
import { answerFromOfficialEvidence, discoverOfficialSources, GeminiUnavailableError } from "./gemini";
import { extractFromUrl, parseLegalHierarchy, slugifyDocument } from "./ingestion";
import { extractSearchHint, lexicalRelevance, normalizeLegalQuery } from "./query";
import {
  applySearchDiscoveryConfidence,
  searchDiscoverySafety,
} from "./search-discovery-safety";
import type {
  DocumentDetail,
  EffectiveStatus,
  OnlineLegalSource,
  SearchCandidate,
  SearchHint,
  TaxSearchResponse,
} from "./types";

const DOCUMENT_REVALIDATE_SECONDS = 7 * 24 * 60 * 60;

function normalizeNumber(value: string) {
  return normalizeLegalQuery(value).replace(/\s+/g, "");
}

function yearScore(date: string | null | undefined) {
  const year = Number(date?.slice(0, 4));
  if (!year) return 0;
  const currentYear = new Date().getFullYear();
  if (year === currentYear) return 3.2;
  if (year === currentYear - 1) return 1.7;
  if (year === currentYear - 2) return 0.7;
  if (year <= currentYear - 5) return -0.55;
  return 0;
}

function amendmentScore(value: string) {
  const normalized = normalizeLegalQuery(value);
  if (/\b(?:sua doi bo sung|thay the|bai bo)\b/.test(normalized)) return 2.2;
  if (/\b(?:quy dinh chi tiet|huong dan thi hanh)\b/.test(normalized)) return 0.35;
  return 0;
}

function sourceScore(query: string, source: OnlineLegalSource) {
  const hint = extractSearchHint(query);
  const haystack = normalizeLegalQuery(
    `${source.document_number ?? ""} ${source.document_type ?? ""} ${source.title} ${source.snippet} ${source.url}`,
  );
  let score = source.score + lexicalRelevance(query, haystack);
  if (hint.number && new RegExp(`(?:^|[^0-9])${hint.number}(?:/|[^0-9]|$)`).test(haystack)) score += 2.5;
  if (hint.year && haystack.includes(hint.year)) score += 1.8;
  if (hint.type && haystack.includes(normalizeLegalQuery(hint.type))) score += 0.8;
  if (source.document_number && exactSourceMatch(source, hint)) score += 2.2;
  if (hint.asksQuestion) {
    score += yearScore(source.issued_date) * 0.35;
  }
  return score;
}

function exactSourceMatch(source: OnlineLegalSource, hint: SearchHint) {
  const numberText = normalizeLegalQuery(source.document_number || source.title);
  const typeText = normalizeLegalQuery(source.document_type || source.title);
  const numberMatches = !hint.number || new RegExp(`(?:^|[^0-9])${hint.number}(?:/|[^0-9]|$)`).test(numberText);
  const yearMatches = !hint.year || numberText.includes(hint.year);
  const typeMatches = !hint.type || typeText.includes(normalizeLegalQuery(hint.type));
  return numberMatches && yearMatches && typeMatches;
}

function sourceCandidate(source: OnlineLegalSource): SearchCandidate {
  const number = source.document_number?.trim() || source.title.match(/\b\d{1,4}\s*\/\s*20\d{2}\s*\/\s*[A-ZĐ0-9-]+/iu)?.[0] || source.title;
  return {
    id: source.id,
    number: number.replace(/\s+/g, ""),
    title: source.title,
    type: governmentNumberType(number, source.document_type || inferType(number, source.title)),
    issuer: governmentNumberIssuer(number) || source.issuer || "Chưa xác định cơ quan ban hành",
    issued_date: source.issued_date || null,
    source_url: source.url,
    source_label: source.source_label,
    status: source.status,
    status_source_url: source.status_source_url,
    action_url: source.official_page_url ?? source.url,
  };
}

function documentCandidate(document: DocumentDetail): SearchCandidate {
  return {
    id: document.id,
    number: document.number,
    title: document.title,
    type: document.type,
    issuer: document.issuer,
    issued_date: document.issued_date,
    source_url: document.source_url,
    source_label: document.source_label,
    status: document.status,
    status_source_url: document.status_source_url,
  };
}

function uniqueCandidates(candidates: SearchCandidate[]) {
  const seen = new Set<string>();
  return candidates.filter((candidate) => {
    const key = `${normalizeNumber(candidate.number)}:${normalizeLegalQuery(candidate.issuer)}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function inferType(number: string, title: string) {
  const value = normalizeLegalQuery(`${number} ${title}`);
  if (value.includes("nghi dinh") || value.includes("nd-cp")) return "Nghị định";
  if (value.includes("thong tu") || /\btt-[a-z0-9-]+\b/.test(value)) return "Thông tư";
  if (value.includes("nghi quyet") || value.includes("nq-") || value.includes("nq ")) return "Nghị quyết";
  if (value.includes("quyet dinh") || value.includes("qd-")) return "Quyết định";
  if (value.includes("luat")) return "Luật";
  return "Văn bản pháp luật";
}

function inferIssuer(text: string) {
  const sample = text.slice(0, 12_000).toLocaleUpperCase("vi");
  if (sample.includes("ỦY BAN THƯỜNG VỤ QUỐC HỘI")) return "Ủy ban Thường vụ Quốc hội";
  if (sample.includes("QUỐC HỘI")) return "Quốc hội";
  if (sample.includes("BỘ TÀI CHÍNH")) return "Bộ Tài chính";
  if (sample.includes("TỔNG CỤC THUẾ")) return "Tổng cục Thuế";
  if (sample.includes("CỤC THUẾ")) return "Cục Thuế";
  if (sample.includes("THỦ TƯỚNG CHÍNH PHỦ")) return "Thủ tướng Chính phủ";
  if (sample.includes("CHÍNH PHỦ")) return "Chính phủ";
  return "Đang đối chiếu";
}

function dateFromVietnamese(text: string, prefix: RegExp) {
  const match = text.match(prefix);
  if (!match) return null;
  const day = Number(match[1]);
  const month = Number(match[2]);
  const year = Number(match[3]);
  if (!day || !month || year < 1900) return null;
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function inferIssuedDate(text: string) {
  return dateFromVietnamese(text.slice(0, 12_000), /ngày\s+(\d{1,2})\s+tháng\s+(\d{1,2})\s+năm\s+(\d{4})/iu);
}

function inferStatus(effectiveDate: string | null): EffectiveStatus {
  if (!effectiveDate) return "unknown";
  return effectiveDate > vietnamLegalDate() ? "upcoming" : "effective";
}

function cleanTitle(sourceTitle: string, number: string) {
  const title = sourceTitle
    .replace(/\s*[|·]\s*(?:Cổng|Bộ|Trang|Hệ thống|Cơ sở dữ liệu).*/iu, "")
    .replace(/^\s*(?:Toàn văn\s+)?/iu, "")
    .trim();
  return title || number;
}

const cachedDocumentFromSource = unstable_cache(
  async (url: string, title: string, expectedNumber: string, expectedEffectiveDate: string | null): Promise<DocumentDetail> => {
    const extracted = await extractFromUrl(url);
    if (extracted.requiresOcr) {
      throw new Error("Văn bản nguồn là PDF scan và hiện chưa có lớp chữ để hiển thị toàn văn.");
    }
    if (extracted.officialText.trim().length < 800) {
      throw new Error("Nguồn chính thức chưa cung cấp đủ nội dung chữ để hiển thị toàn văn.");
    }

    const header = extracted.officialText.slice(0, 2_000);
    const labeledNumber = header.match(/(?:^|\n)\s*Số\s*:\s*([^\n]{1,100})/iu)?.[1];
    const number = extractExactLegalNumber(labeledNumber ?? header);
    if (!number || (expectedNumber && legalIdentifier(number) !== legalIdentifier(expectedNumber)) ||
        looksLikeGovernmentPortalShell(extracted.officialText) ||
        !hasUsableLegalDocumentText(extracted.officialText, number)) {
      throw new Error("Chưa xác minh được số hiệu trong toàn văn chính thức.");
    }
    const provisions = parseLegalHierarchy(extracted.officialText).map((provision, index) => ({
      id: `${slugifyDocument(number)}-${index}`,
      type: provision.provisionType,
      identifier: provision.identifier,
      article: provision.article,
      heading: provision.heading,
      official_text: provision.officialText,
      order_index: provision.orderIndex,
    }));
    const issuedDate = inferIssuedDate(extracted.officialText);
    const effectiveDate = parseOfficialDate(expectedEffectiveDate ?? "") ?? inferEffectiveDateFromLegalText(extracted.officialText, issuedDate);

    return {
      id: slugifyDocument(`${number}-${url}`),
      number,
      title: cleanTitle(title, number),
      type: governmentNumberType(number, inferType(number, title)),
      issuer: governmentNumberIssuer(number) || inferIssuer(extracted.officialText),
      issued_date: issuedDate,
      effective_date: effectiveDate,
      status: inferStatus(effectiveDate),
      source_url: extracted.sourceUrl || url,
      source_label: new URL(extracted.sourceUrl || url).hostname.replace(/^www\./, ""),
      last_verified_at: new Date().toISOString(),
      extraction_method: extracted.extractionMethod,
      quality_score: extracted.qualityScore,
      verification_notes: `Toàn văn được trích xuất từ ${extracted.fileName ?? "nguồn công bố chính thức"}.`,
      official_text: extracted.officialText,
      provisions,
    };
  },
  ["thue-ro-official-document-v7"],
  { revalidate: DOCUMENT_REVALIDATE_SECONDS, tags: ["official-legal-documents"] },
);

function documentQuestionScore(query: string, document: DocumentDetail) {
  return (
    lexicalRelevance(query, `${document.number} ${document.title} ${document.official_text.slice(0, 25_000)}`) +
    yearScore(document.issued_date) * 0.25 +
    amendmentScore(document.title) * 0.2 +
    (document.status_source_url ? 0.45 : 0)
  );
}

function evidenceForQuestion(query: string, documents: DocumentDetail[]) {
  return documents.map((document) => {
    const ranked = document.provisions
      .map((provision) => ({
        provision,
        score: lexicalRelevance(
          query,
          `${provision.identifier ?? ""} ${provision.heading ?? ""} ${provision.official_text}`,
        ),
      }))
      .filter((entry) => entry.score >= 0.22)
      .sort((left, right) => right.score - left.score || left.provision.order_index - right.provision.order_index)
      .slice(0, 8)
      .map(({ provision }) =>
        `${provision.identifier ?? "Nội dung"}${provision.heading ? ` — ${provision.heading}` : ""}\n${provision.official_text.slice(0, 5_000)}`,
      );
    return {
      document_number: document.number,
      title: document.title,
      issued_date: document.issued_date,
      effective_date: document.effective_date,
      status: document.status,
      excerpts: ranked,
    };
  }).filter((document) => document.excerpts.length > 0);
}

function compactExcerpt(value: string, maxLength = 900) {
  const text = value.replace(/\s+/g, " ").trim();
  if (text.length <= maxLength) return text;
  const shortened = text.slice(0, maxLength);
  const sentenceEnd = Math.max(shortened.lastIndexOf(". "), shortened.lastIndexOf("; "));
  return `${shortened.slice(0, sentenceEnd > 420 ? sentenceEnd + 1 : maxLength).trim()}…`;
}

function extractiveAnswer(query: string, documents: DocumentDetail[]) {
  const ranked = documents
    .flatMap((document) =>
      document.provisions.map((provision) => ({
        document,
        provision,
        score:
          lexicalRelevance(
            query,
            `${provision.identifier ?? ""} ${provision.heading ?? ""} ${provision.official_text}`,
          ),
      })),
    )
    .filter((item) => item.score >= 0.22 && item.provision.official_text.trim().length > 80)
    .sort((left, right) => right.score - left.score || left.provision.order_index - right.provision.order_index);

  const selected: typeof ranked = [];
  const seen = new Set<string>();
  for (const item of ranked) {
    const key = `${item.document.number}:${item.provision.identifier ?? item.provision.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    selected.push(item);
    if (selected.length >= 3) break;
  }

  if (!selected.length) {
    return "Đã tìm thấy văn bản có liên quan, nhưng chưa xác định được Điều/Khoản đủ gần với câu hỏi. Toàn văn của văn bản chính được hiển thị bên dưới để tiếp tục đối chiếu.";
  }

  return [
    "Hệ thống đã ưu tiên văn bản mới và văn bản sửa đổi, bổ sung khi đối chiếu câu hỏi. Dưới đây là các căn cứ gần nhất được trích trực tiếp; cần đọc đầy đủ Điều/Khoản trước khi áp dụng cho hồ sơ cụ thể.",
    ...selected.map(({ document, provision }) =>
      `${document.number} — ${provision.identifier ?? "Nội dung liên quan"}${provision.heading ? ` — ${provision.heading}` : ""}\n${compactExcerpt(provision.official_text)}`,
    ),
  ].join("\n\n");
}

export async function searchTaxLaw(query: string, userQuery = query, forceQuestion = false): Promise<TaxSearchResponse> {
  const hint = extractSearchHint(userQuery);
  if (forceQuestion) hint.asksQuestion = true;
  const retrievedAt = new Date().toISOString();
  const discovery = await discoverOfficialSources(query);
  const conflicts = discovery.groundingCrossCheck?.conflicts ?? [];
  const exact = extractExactLegalNumber(userQuery);
  const rankedSources = discovery.sources.filter((source) => {
    const number = source.document_number || extractExactLegalNumber(source.title) || "";
    return !knownInactiveLegalNumber(number) && !inactiveLegalStatus(source.status) &&
      (!exact || hint.asksQuestion || !number || legalIdentifier(number) === legalIdentifier(exact));
  }).sort(
    (left, right) => sourceScore(query, right) - sourceScore(query, left),
  );

  const shorthandCandidates =
    hint.number && hint.type && !hint.year && !exact && !hint.asksQuestion
      ? uniqueCandidates(
          rankedSources
            .filter((source) => exactSourceMatch(source, hint))
            .map(sourceCandidate),
        ).sort((left, right) => (right.issued_date ?? "").localeCompare(left.issued_date ?? "")).slice(0, 10)
      : [];

  if (shorthandCandidates.length > 1) {
    const shorthandType = hint.type ?? "Văn bản";
    const safety = searchDiscoverySafety(discovery.warnings, conflicts, false);
    return {
      query_normalized: hint.normalized,
      query_kind: "document",
      direct_answer: `Có nhiều ${shorthandType.toLocaleLowerCase("vi")} mang số ${hint.number}. Chọn đúng năm, cơ quan ban hành hoặc trích yếu để mở toàn văn.`,
      document: null,
      candidates: shorthandCandidates,
      warnings: safety.warnings,
      confidence: applySearchDiscoveryConfidence(0.92, safety),
      retrieved_at: retrievedAt,
    };
  }

  const extracted: DocumentDetail[] = [];
  const seen = new Set<string>();
  const sourceLimit = hint.asksQuestion ? 8 : 6;
  const maximumDocuments = hint.asksQuestion ? 4 : 1;
  const limited = rankedSources.slice(0, sourceLimit);
  const extractionWarnings: string[] = [];
  for (let offset = 0; offset < limited.length; offset += 3) {
    const group = await Promise.allSettled(limited.slice(offset, offset + 3).map(async (source) => {
      const number = extractExactLegalNumber(source.document_number ?? source.title) ?? "";
      const document = await cachedDocumentFromSource(source.url, source.title, number, source.effective_date ?? null);
      if (!hint.asksQuestion && hint.number && !exactSourceMatch({ ...source, document_number: document.number, document_type: document.type }, hint)) return null;
      return checkDocumentEffectivity(document, source.official_page_url);
    }));
    for (const entry of group) {
      if (entry.status === "rejected") {
        extractionWarnings.push("Một số nguồn chính thức chưa cung cấp toàn văn dạng chữ đã xác minh.");
        continue;
      }
      const document = entry.value;
      if (!document || inactiveLegalStatus(document.status)) continue;
      const key = legalIdentifier(document.number);
      if (seen.has(key)) continue;
      seen.add(key);
      extracted.push(document);
    }
    if (extracted.length >= maximumDocuments) break;
  }

  const selection = hint.asksQuestion ? currentLawDocuments(userQuery, extracted) : null;
  const eligible = selection?.eligible ?? extracted;
  if (hint.asksQuestion) {
    eligible.sort((left, right) => documentQuestionScore(userQuery, right) - documentQuestionScore(userQuery, left));
  }

  const primary = eligible[0] ?? null;
  if (!primary) {
    const safety = searchDiscoverySafety(discovery.warnings, conflicts, false);
    const candidates = hint.asksQuestion ? [] : uniqueCandidates(rankedSources
      .filter((source) => !!source.document_number && (!hint.number || exactSourceMatch(source, hint)))
      .map(sourceCandidate)).slice(0, 8);
    return {
      query_normalized: hint.normalized,
      query_kind: hint.asksQuestion ? "question" : "document",
      direct_answer: hint.asksQuestion
        ? "Chưa tìm đủ căn cứ chính thức phù hợp với kỳ áp dụng để trả lời câu hỏi này."
        : candidates.length ? "Đã tìm thấy nguồn công bố. Mở ngay bản gốc trong khi toàn văn trên trang được xử lý."
        : "Chưa tìm thấy văn bản phù hợp trên các nguồn đang truy cập.",
      document: null,
      candidates,
      warnings: Array.from(new Set([...safety.warnings, ...(selection?.warnings ?? []), ...extractionWarnings])).slice(0, 5),
      confidence: applySearchDiscoveryConfidence(0.35, safety),
      retrieved_at: retrievedAt,
    };
  }

  const resolvedSafety = searchDiscoverySafety(discovery.warnings, conflicts, true);
  const warnings = Array.from(new Set([...resolvedSafety.warnings, ...(selection?.warnings ?? [])]));
  let answer = `Đã tìm thấy ${primary.number}: ${primary.title}.`;
  let confidence = hint.number ? 0.9 : 0.78;
  if (hint.asksQuestion) {
    try {
      answer = await answerFromOfficialEvidence(userQuery, evidenceForQuestion(userQuery, eligible.slice(0, maximumDocuments)));
      confidence = 0.86;
    } catch (error) {
      answer = extractiveAnswer(userQuery, eligible);
      confidence = 0.72;
      if (error instanceof GeminiUnavailableError) {
        warnings.push("Chế độ tổng hợp câu trả lời đang tạm giới hạn; phần trên là các căn cứ gần nhất được trích trực tiếp từ văn bản chính thức.");
      }
    }
  }

  const relatedCandidates = hint.asksQuestion
    ? uniqueCandidates(eligible.slice(1).map(documentCandidate)).slice(0, 5)
    : [];

  return {
    query_normalized: hint.normalized,
    query_kind: hint.asksQuestion ? "question" : "document",
    direct_answer: answer,
    document: primary,
    candidates: relatedCandidates,
    warnings: Array.from(new Set(warnings)).slice(0, 5),
    confidence: applySearchDiscoveryConfidence(confidence, resolvedSafety),
    retrieved_at: retrievedAt,
  };
}
