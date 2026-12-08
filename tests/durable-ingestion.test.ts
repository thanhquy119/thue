import assert from "node:assert/strict";
import test from "node:test";
import { hasUsableLegalDocumentText } from "../lib/legal/document-quality.ts";
import {
  documentStorageKey,
  extractionPriority,
  pageBatches,
  validateDurableLegalText,
  type DurableOcrPage,
} from "../lib/legal/durable-ingestion-types.ts";

function legalText(number = "94/2026/TT-BTC", date = "ngày 1 tháng 7 năm 2026") {
  const paragraph = "Thông tư quy định dữ liệu, tiêu chí, trách nhiệm và quy trình quản lý thuế phải được thực hiện khách quan, minh bạch, đầy đủ. ".repeat(8);
  return `
BỘ TÀI CHÍNH
Số: ${number}
Hà Nội, ${date}
THÔNG TƯ
QUY ĐỊNH VỀ QUẢN LÝ TUÂN THỦ, QUẢN LÝ RỦI RO TRONG QUẢN LÝ THUẾ

Điều 1. Phạm vi điều chỉnh
${paragraph}

Điều 2. Đối tượng áp dụng
${paragraph}

Điều 3. Nguyên tắc thực hiện
${paragraph}
`;
}

function page(page: number, score = 0.82, similarity = 0.95): DurableOcrPage {
  return {
    page,
    text: `Trang ${page}. Nội dung pháp lý đủ dài để xác nhận lớp chữ của trang này trong toàn văn.`.repeat(3),
    score,
    similarity,
    chosenPass: "consensus",
    notices: [],
  };
}

test("uses DOCX before DOC, PDF text, HTML and OCR", () => {
  assert.ok(extractionPriority("docx") < extractionPriority("doc"));
  assert.ok(extractionPriority("doc") < extractionPriority("pdf_text"));
  assert.ok(extractionPriority("pdf_text") < extractionPriority("html"));
  assert.ok(extractionPriority("html") < extractionPriority("ocr"));
});

test("splits OCR into deterministic page batches", () => {
  assert.deepEqual(pageBatches(8, 3), [[1, 2, 3], [4, 5, 6], [7, 8]]);
  assert.deepEqual(pageBatches(0, 3), []);
});

test("creates a stable storage key from a Vietnamese document number", () => {
  assert.equal(documentStorageKey("94/2026/TT-BTC"), "94-2026-tt-btc");
});

test("accepts complete legal OCR matching number, date and all pages", () => {
  const result = validateDurableLegalText({
    expectedNumber: "94/2026/TT-BTC",
    issuedDate: "2026-07-01",
    text: legalText(),
    extractionMethod: "ocr",
    qualityScore: 0.84,
    totalPages: 4,
    pages: [page(1), page(2), page(3), page(4)],
  });
  assert.equal(result.accepted, true);
  assert.equal(result.metrics.pageCoverage, 1);
});

test("accepts zero-padded Vietnamese dates preserved by OCR", () => {
  for (const date of [
    "ngày 01 tháng 7 năm 2026",
    "ngày 1 tháng 07 năm 2026",
    "ngày 01 tháng 07 năm 2026",
  ]) {
    const result = validateDurableLegalText({
      expectedNumber: "94/2026/TT-BTC",
      issuedDate: "2026-07-01",
      text: legalText("94/2026/TT-BTC", date),
      extractionMethod: "ocr",
      qualityScore: 0.84,
      totalPages: 4,
      pages: [page(1), page(2), page(3), page(4)],
    });
    assert.equal(result.accepted, true, date);
  }
});

test("uses the exact number and date in a consolidated law's authentication block", () => {
  const body = "LUẬT THUẾ TIÊU THỤ ĐẶC BIỆT\nĐiều 1. Phạm vi điều chỉnh\nĐiều 2. Đối tượng chịu thuế\n"
    + "Nội dung hợp nhất của văn bản. ".repeat(1_100);
  const authentication = "\nVĂN PHÒNG QUỐC HỘI\nSố: 111/VBHN-VPQH\nXÁC THỰC VĂN BẢN HỢP NHẤT\nHà Nội, ngày 20 tháng 5 năm 2026\nCHỦ NHIỆM";
  const input = { expectedNumber: "111/VBHN-VPQH", issuedDate: "2026-05-20", extractionMethod: "docx" as const, qualityScore: 0.9 };
  assert.equal(validateDurableLegalText({ ...input, text: body + authentication }).accepted, true);
  assert.equal(hasUsableLegalDocumentText(body + authentication, input.expectedNumber), true);
  assert.equal(validateDurableLegalText({ ...input, expectedNumber: "114/VBHN-VPQH", text: body + authentication }).accepted, false);
  const reference = authentication.replace("Số:", "Tham khảo văn bản số");
  assert.equal(hasUsableLegalDocumentText(body + reference, input.expectedNumber), false);
});

test("requires review when one OCR page is missing", () => {
  const result = validateDurableLegalText({
    expectedNumber: "94/2026/TT-BTC",
    issuedDate: "2026-07-01",
    text: legalText(),
    extractionMethod: "ocr",
    qualityScore: 0.84,
    totalPages: 4,
    pages: [page(1), page(2), page(4)],
  });
  assert.equal(result.status, "needs_review");
  assert.match(result.warnings.join(" "), /trang 3/i);
});

test("requires review when the requested document number is absent", () => {
  const result = validateDurableLegalText({
    expectedNumber: "94/2026/TT-BTC",
    issuedDate: "2026-07-01",
    text: legalText("93/2026/TT-BTC"),
    extractionMethod: "pdf_text",
    qualityScore: 0.9,
  });
  assert.equal(result.accepted, false);
  assert.match(result.warnings.join(" "), /94\/2026\/TT-BTC/i);
});

test("requires review for portal shell even when it contains the number", () => {
  const shell = `
Thông tư số 94/2026/TT-BTC
English 中文 Trang chủ Chính phủ Nước CHXHCN Việt Nam
Thư điện tử công vụ Chính phủ Báo điện tử Chính phủ
Lai Châu 22° Điện Biên 23° Tuyên Quang 24°
Điều 1 Điều 2
`.repeat(20);
  const result = validateDurableLegalText({
    expectedNumber: "94/2026/TT-BTC",
    text: shell,
    extractionMethod: "html",
    qualityScore: 0.9,
  });
  assert.equal(result.accepted, false);
  assert.match(result.warnings.join(" "), /khung menu|Cổng Chính phủ/i);
});

test("requires review for low-quality or divergent OCR pages", () => {
  const result = validateDurableLegalText({
    expectedNumber: "94/2026/TT-BTC",
    issuedDate: "2026-07-01",
    text: `${legalText()}\n${"[không đọc rõ]\n".repeat(8)}`,
    extractionMethod: "ocr",
    qualityScore: 0.66,
    totalPages: 4,
    pages: [page(1), page(2, 0.59, 0.6), page(3), page(4)],
  });
  const warnings = result.warnings.join(" ");
  assert.equal(result.accepted, false);
  assert.match(warnings, /chất lượng/i);
  assert.match(warnings, /không đọc rõ/i);
  assert.match(warnings, /khác nhau/i);
});

test("17/17 OCR pages at 47% remain blocked until the difficult page recovers", () => {
  const pages = Array.from({ length: 17 }, (_, index) => page(index + 1, index === 16 ? 0.47 : 0.85));
  const input = {
    expectedNumber: "109/2026/TT-BTC",
    text: legalText("109/2026/TT-BTC"),
    extractionMethod: "ocr",
    qualityScore: 0.9,
    totalPages: 17,
    pages,
  };
  const blocked = validateDurableLegalText(input);
  assert.equal(blocked.metrics.pageCoverage, 1);
  assert.equal(blocked.accepted, false);
  assert.match(blocked.warnings.join(" "), /47%/u);
  const recovered = validateDurableLegalText({ ...input, pages: pages.map((item) => ({ ...item, score: 0.85 })) });
  assert.equal(recovered.accepted, true);
});
