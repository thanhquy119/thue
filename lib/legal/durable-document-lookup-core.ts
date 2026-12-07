import type { DurablePublishedRevision } from "./durable-document-store.ts";
import type { DurableIngestionState } from "./durable-ingestion-types.ts";
import type { TaxSearchResponse } from "./types.ts";

export const LEGAL_NUMBER_PATTERN = /\b\d{1,7}(?:\.\d+)?\s*\/\s*(?:19\d{2}|20\d{2})\s*\/\s*(?:[A-ZĐ]{2,}[A-ZĐ0-9-]*|QH\d*)\b|\b\d{1,7}(?:\.\d+)?\s*\/\s*(?:[A-ZĐ]{2,}[A-ZĐ0-9]*-[A-ZĐ0-9]+(?:-[A-ZĐ0-9]+)*|UBTVQH\d*)\b/iu;

export function extractExactLegalNumber(value: string) {
  const match = value.match(LEGAL_NUMBER_PATTERN)?.[0];
  return match ? match.replace(/\s+/g, "").replace(/ND-CP/giu, "NĐ-CP").replace(/QD-/giu, "QĐ-").toLocaleUpperCase("vi") : null;
}

function compactPageRanges(pages: number[]) {
  const sorted = [...new Set(pages.filter(Number.isFinite))].sort((left, right) => left - right);
  const ranges: string[] = [];
  let start = sorted[0];
  let previous = sorted[0];
  for (let index = 1; index <= sorted.length; index += 1) {
    const current = sorted[index];
    if (current === previous + 1) {
      previous = current;
      continue;
    }
    if (start !== undefined && previous !== undefined) {
      ranges.push(start === previous ? String(start) : `${start}–${previous}`);
    }
    start = current;
    previous = current;
  }
  const visible = ranges.slice(0, 8);
  return `${visible.join(", ")}${ranges.length > visible.length ? ", …" : ""}`;
}

function compactWarning(value: string) {
  const match = value.match(/^Thiếu nội dung đạt yêu cầu ở trang (.+) \((\d+)\/(\d+) trang\)\.$/u);
  if (!match) return value;
  const pages = match[1]
    .split(",")
    .map((item) => Number(item.trim()))
    .filter(Number.isFinite);
  const covered = Number(match[2]);
  const total = Number(match[3]);
  const missing = Math.max(0, total - covered);
  const examples = compactPageRanges(pages);
  return `Bản nhập nền còn thiếu ${missing}/${total} trang đạt yêu cầu${examples ? `; các đoạn thiếu tiêu biểu: ${examples}` : ""}.`;
}

function compactWarnings(values: Array<string | null | undefined>) {
  return Array.from(new Set(values.filter((value): value is string => Boolean(value)).map(compactWarning)));
}

export function responseFromDurableRecord(
  query: string,
  number: string,
  state: DurableIngestionState | null,
  revision: DurablePublishedRevision | null,
): TaxSearchResponse | null {
  const retrievedAt = new Date().toISOString();
  if (revision?.validation.accepted && revision.document.number.toLocaleUpperCase("vi") === number.toLocaleUpperCase("vi")) {
    return {
      query_normalized: number.toLocaleLowerCase("vi"),
      query_kind: "document",
      direct_answer: `Đã tìm thấy ${number} trong kho văn bản đã được nhập và kiểm tra tự động.`,
      document: revision.document,
      candidates: [],
      warnings: [],
      confidence: 0.99,
      retrieved_at: retrievedAt,
    };
  }
  if (!state) return null;

  if (state.status === "processing") {
    return {
      query_normalized: number.toLocaleLowerCase("vi"),
      query_kind: "document",
      direct_answer: `Đã xác định ${number}; hệ thống đang xử lý nền ở bước ${state.stage}. Toàn văn chỉ được hiển thị sau khi đủ trang và vượt qua kiểm tra chất lượng.`,
      ingestion: { number, status: state.status, processedPages: state.processedPages, totalPages: state.totalPages, updatedAt: state.updatedAt },
      document: null,
      candidates: [],
      warnings: compactWarnings(state.warnings),
      confidence: 0.82,
      retrieved_at: retrievedAt,
    };
  }
  if (state.status === "needs_review") {
    const complete = state.totalPages > 0 && state.processedPages >= state.totalPages;
    const progress = state.totalPages > 0
      ? complete
        ? ` Đã xử lý đủ ${state.totalPages}/${state.totalPages} trang, nhưng kết quả chưa vượt qua kiểm tra chất lượng.`
        : ` Lượt nhập gần nhất đã xử lý ${state.processedPages}/${state.totalPages} trang; chưa đủ toàn bộ trang.`
      : "";
    return {
      query_normalized: number.toLocaleLowerCase("vi"),
      query_kind: "document",
      direct_answer: `Đã xác định đúng ${number}, nhưng kết quả nhập chưa đủ điều kiện công bố toàn văn.${progress} Hệ thống ưu tiên nguồn DOCX, DOC, PDF hoặc HTML có lớp chữ; nội dung OCR chưa đạt yêu cầu cần được xử lý lại hoặc kiểm tra trước khi công bố.`,
      ingestion: { number, status: state.status, processedPages: state.processedPages, totalPages: state.totalPages, updatedAt: state.updatedAt },
      document: null,
      candidates: [],
      warnings: compactWarnings(state.warnings),
      confidence: 0.76,
      retrieved_at: retrievedAt,
    };
  }
  if (state.status === "failed") {
    return {
      query_normalized: number.toLocaleLowerCase("vi"),
      query_kind: "document",
      direct_answer: `Đã xác định ${number}, nhưng lượt nhập gần nhất thất bại. Hệ thống sẽ tự thử nguồn chữ khác hoặc chạy lại; chưa dùng nội dung chưa kiểm chứng làm toàn văn.`,
      ingestion: { number, status: state.status, processedPages: state.processedPages, totalPages: state.totalPages, updatedAt: state.updatedAt },
      document: null,
      candidates: [],
      warnings: compactWarnings([state.error, ...state.warnings]),
      confidence: 0.58,
      retrieved_at: retrievedAt,
    };
  }
  return null;
}
