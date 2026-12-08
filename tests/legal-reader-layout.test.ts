import { governmentNumberIssuer, governmentNumberType, parseLatestGazetteTaxDocuments } from "../lib/legal/latest-government-tax-feed.ts";
import assert from "node:assert/strict";
import test from "node:test";
import { buildLegalReaderBlocks } from "../lib/legal/reader-layout.ts";
import { legalSourceHtmlToText } from "../lib/legal/source-table-text.ts";
import { reviewedPublicationSources } from "../lib/legal/reviewed-publications.ts";
import { parseRegistryExactRecord } from "../lib/legal/official-effectivity-pages.ts";

test("builds the appendix table in the 179/2026 reader from the older flattened text", () => {
  const blocks = buildLegalReaderBlocks(`Danh SÁCH nhóm ngành ĐÀO TẠO (Kèm theo Nghị định số 179/2026/NĐ-CP) _____

STT Nhóm ngành

1 Sinh học

2 Sinh học ứng dụng

3 Khoa học vật chất

Mẫu số 01
ĐƠN ĐỀ NGHỊ`, "appendix");
  assert.deepEqual(blocks.map((block) => block.kind), ["appendix-title", "appendix-note", "table", "form-title", "appendix-title"]);
  const table = blocks.find((block) => block.kind === "table");
  assert.deepEqual(table?.rows, [["STT", "Nhóm ngành"], ["1", "Sinh học"], ["2", "Sinh học ứng dụng"], ["3", "Khoa học vật chất"]]);
  assert.equal(table?.headerRows, 1);
});

test("retains duplicate row labels, empty cells, amended values and escaped separators", () => {
  const text = legalSourceHtmlToText(`<p>Nội dung.</p><table>
    <tr><th colspan="2">Nhóm &amp; mức thu</th><th>Ghi chú</th></tr>
    <tr><td rowspan="2">Hộ</td><td>10</td><td>A | B</td></tr>
    <tr><td>20</td><td></td></tr>
    <tr><td>Hộ</td><td>30</td><td></td></tr>
    </table><p>Ghi chú: tiếp tục.</p>`);
  const blocks = buildLegalReaderBlocks(text);
  assert.deepEqual(blocks.map((block) => block.kind), ["paragraph", "table", "paragraph"]);
  const table = blocks.find((block) => block.kind === "table");
  assert.equal(table?.headerRows, 1);
  assert.deepEqual(table?.rows, [["Nhóm & mức thu", "", "Ghi chú"], ["Hộ", "10", "A | B"], ["", "20", ""], ["Hộ", "30", ""]]);
  assert.deepEqual(table?.spans, [{ row: 0, column: 0, rowSpan: 1, colSpan: 2 }, { row: 1, column: 0, rowSpan: 2, colSpan: 1 }]);
});

test("lays out the national header, work-history table and signing blocks in an appendix form", () => {
  const blocks = buildLegalReaderBlocks(`ĐƠN VỊ CẤP
CỘNG HÒA XÃ HỘI CHỦ NGHĨA VIỆT NAM Độc lập - Tự do - Hạnh phúc
GIẤY XÁC NHẬN

THỜI GIAN CÔNG TÁC
1. Họ và tên: ………….
□ Pháp luật về thuế
[TABLE]
| Thời gian | Bộ phận làm việc | Chức danh, ngạch/bậc, công việc đảm nhận |
| Từ tháng….năm…. | | |
| | | |
[/TABLE]
[TABLE]
| Danh sách giấy tờ gửi kèm | | ………, ngày……tháng……năm…… NGƯỜI LÀM ĐƠN (Ký và ghi rõ họ tên) |
[/TABLE]
TM. ĐƠN VỊ CẤP GIẤY XÁC NHẬN
(CHỨC VỤ CỦA NGƯỜI KÝ)
(Ký, ghi rõ họ tên và đóng dấu)`, "form");
  assert.deepEqual(blocks.map((block) => block.kind), [
    "form-letterhead", "form-title", "form-field", "form-choice", "table", "form-signature", "form-signature",
  ]);
  const letterhead = blocks.find((block) => block.kind === "form-letterhead");
  assert.equal(letterhead?.columns[1].parts[1].text, "Độc lập - Tự do - Hạnh phúc");
  assert.equal(blocks[1].text, "GIẤY XÁC NHẬN THỜI GIAN CÔNG TÁC");
  const table = blocks.find((block) => block.kind === "table");
  assert.equal(table?.headerRows, 1);
  assert.deepEqual(table?.rows[2], ["", "", ""]);
  const signatures = blocks.filter((block) => block.kind === "form-signature");
  assert.deepEqual(signatures[0].columns[1].parts.map(({ kind }) => kind), ["date", "role", "instruction"]);
  assert.equal(signatures[0].columns[0].aligned, false);
  assert.match(signatures[1].columns[0].parts[0].text, /CHỨC VỤ CỦA NGƯỜI KÝ/u);
});

test("keeps source line breaks in form cells and prioritizes the number over unrelated title words", () => {
  const text = legalSourceHtmlToText("<table><tr><td><p>NGƯỜI ĐỀ NGHỊ</p><p>(Ký, ghi rõ họ tên)</p></td></tr></table>");
  const [signature] = buildLegalReaderBlocks(text, "form");
  assert.equal(signature.kind, "form-signature");
  assert.match(signature.text, /ĐỀ NGHỊ\n\(Ký/u);
  assert.equal(governmentNumberType("88/2020/TT-BTC", "Nghị định"), "Thông tư");
  assert.equal(governmentNumberIssuer("65/2025/TT-BTC"), "Bộ Tài chính");
  assert.equal(governmentNumberType("123/2026/QH16", "Nghị quyết"), "Nghị quyết");
});

test("parses embedded signature credit separately from the distribution list", () => {
  const blocks = buildLegalReaderBlocks(`Nơi nhận: - Bộ Tài chính; - Văn phòng Chính phủ;
Lưu: VT.
TM. CHÍNH PHỦ
KT. THỦ TƯỚNG PHÓ THỦ TƯỚNG Lê Tiến Châu`, "signature");
  assert.deepEqual(blocks.slice(-4).map((block) => [block.kind, block.text]), [
    ["signature-role", "TM. CHÍNH PHỦ"],
    ["signature-role", "KT. THỦ TƯỚNG"],
    ["signature-role", "PHÓ THỦ TƯỚNG"],
    ["signer", "Lê Tiến Châu"],
  ]);
  assert.deepEqual(blocks.slice(0, 4).map((block) => block.kind), ["recipients", "recipients", "recipients", "recipients"]);
});

test("requires exact registry identity for a publication even when status is unavailable", () => {
  const url = "https://vbpl.moj.gov.vn/TW/Pages/vbpq-thuoctinh.aspx?ItemID=42";
  const html = `<table><tr><td>Số ký hiệu</td><td>109/2026/TT-BTC</td></tr>
    <tr><td>Ngày ban hành</td><td>24/07/2026</td></tr></table>`;
  assert.equal(parseRegistryExactRecord(html, "109/2026/TT-BTC", url)?.issuedDate, "2026-07-24");
  assert.equal(parseRegistryExactRecord(html, "109/2026/TT-BYT", url), null);
  assert.equal(reviewedPublicationSources("109/2026/TT-BYT").length, 0);
  assert.ok(reviewedPublicationSources("109/2026/TT-BTC").some((source) => new URL(source.sourceUrl).searchParams.get("file_name")?.endsWith(".docx")));
});

test("uses a table only for reliable header or cell boundaries and keeps ordinary numbered clauses", () => {
  const text = "1. Phạm vi áp dụng.\n2. Đối tượng áp dụng.\n\nSTT\tMã ngành\tTên ngành\n1\t420101\tSinh học\n2\t440106\tVật lý";
  const blocks = buildLegalReaderBlocks(text);
  assert.deepEqual(blocks.map((block) => block.kind), ["clause", "clause", "table"]);
  assert.deepEqual(blocks.find((block) => block.kind === "table")?.rows[2], ["2", "440106", "Vật lý"]);
});

test("resolves exact identifiers from the public Gazette HTML even without a search API record", () => {
  const html = `<a href="/van-ban/thong-tu-167-2026-tt-btc.htm">Thông tư số 167/2026/TT-BTC quy định miễn phí thăm quan</a>
    <span>Ban hành: 10/11/2026</span>
    <a href="/van-ban/thong-tu-167-2026-tt-byt.htm">Thông tư số 167/2026/TT-BYT về hồ sơ</a>`;
  const source = "https://congbao.chinhphu.vn/van-ban-dang-cong-bao.htm";
  assert.deepEqual(parseLatestGazetteTaxDocuments(html, source, "167/2026/TT-BTC").map((item) => item.number), ["167/2026/TT-BTC"]);
  assert.deepEqual(parseLatestGazetteTaxDocuments(html, source, "167/2026/TT-BYT").map((item) => item.number), ["167/2026/TT-BYT"]);
  assert.deepEqual(parseLatestGazetteTaxDocuments(html, source, "167/2025/TT-BTC"), []);
});
