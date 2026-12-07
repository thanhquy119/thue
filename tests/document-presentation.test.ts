import assert from "node:assert/strict";
import test from "node:test";
import { prepareDocumentForPresentation } from "../lib/legal/document-presentation.ts";
import type { DocumentDetail } from "../lib/legal/types.ts";

function documentWithText(officialText: string): DocumentDetail {
  return {
    id: "circular-82",
    number: "82/2026/TT-BTC",
    title: "Quy định về kinh doanh hàng miễn thuế",
    type: "Thông tư",
    issuer: "Bộ Tài chính",
    issued_date: "2026-06-30",
    effective_date: "2026-07-01",
    status: "effective",
    source_url: "https://congbao.chinhphu.vn/example",
    source_label: "Công báo",
    last_verified_at: new Date(0).toISOString(),
    extraction_method: "docx",
    quality_score: 1,
    verification_notes: "Nguồn được nhập nền theo thứ tự kỹ thuật.",
    official_text: officialText,
    provisions: [
      {
        id: "circular-82-article-11",
        type: "article",
        identifier: "Điều 11",
        article: "11",
        heading: "Điều khoản chuyển tiếp",
        official_text: "Nội dung cũ đang dính phần ký và phụ lục.",
        order_index: 1100,
      },
    ],
  };
}

test("separates signature and appendix from the final article without changing official text", () => {
  const original = `BỘ TÀI CHÍNH\nSố: 82/2026/TT-BTC\nTHÔNG TƯ\nQuy định về kinh doanh hàng miễn thuế\n\nĐiều 10. Trách nhiệm thi hành\nCác đơn vị có trách nhiệm thi hành Thông tư này.\n\nĐiều 11. Điều khoản chuyển tiếp\n1. Doanh nghiệp tiếp tục hoạt động theo quy định.\n2. Việc thay đổi địa điểm thực hiện theo Thông tư này./. KT. BỘ TRƯỞNG\nTHỨ TRƯỞNG\nNguyễn Đức Chi\nPhụ lục (Kèm theo Thông tư số 82/2026/TT-BTC)\nMẫu số 01\nTÊN DOANH NGHIỆP`;
  const prepared = prepareDocumentForPresentation(documentWithText(original));

  assert.equal(prepared.official_text, original);
  assert.equal(prepared.verification_notes, null);

  const article11 = prepared.provisions.find((provision) => provision.identifier === "Điều 11");
  assert.ok(article11);
  assert.match(article11.official_text, /Việc thay đổi địa điểm/u);
  assert.match(article11.official_text, /\.\/\.$/u);
  assert.equal(article11.official_text.includes("KT. BỘ TRƯỞNG"), false);
  assert.equal(article11.official_text.includes("Mẫu số 01"), false);
  assert.equal(article11.id, "circular-82-article-11");

  const signature = prepared.provisions.find((provision) => provision.identifier === "Phần ký và nơi nhận");
  const appendix = prepared.provisions.find((provision) => provision.identifier === "Phụ lục");
  assert.match(signature?.official_text ?? "", /KT\. BỘ TRƯỞNG/u);
  assert.match(appendix?.official_text ?? "", /Mẫu số 01/u);
});

test("separates an appendix that starts on a new line even when no signature is present", () => {
  const prepared = prepareDocumentForPresentation(documentWithText(`THÔNG TƯ\nĐiều 1. Phạm vi\nNội dung chính.\n\nĐiều 2. Hiệu lực\nThông tư có hiệu lực từ ngày công bố.\nPHỤ LỤC I\nDANH MỤC BIỂU MẪU`));

  const article2 = prepared.provisions.find((provision) => provision.identifier === "Điều 2");
  assert.equal(article2?.official_text, "Thông tư có hiệu lực từ ngày công bố.");
  assert.match(
    prepared.provisions.find((provision) => provision.identifier === "Phụ lục I")?.official_text ?? "",
    /DANH MỤC BIỂU MẪU/u,
  );
});

test("recovers OCR articles whose headings contain Markdown or split structural markers", () => {
  const prepared = prepareDocumentForPresentation(documentWithText(`BỘ TÀI CHÍNH\nSố: 94/2026/TT-BTC\nTHÔNG TƯ\nQuy định về quản lý tuân thủ, quản lý rủi ro trong quản lý thuế\n\n**Điều 3. Giải thích từ ngữ** Trong Thông tư này, các từ ngữ dưới đây được hiểu như sau:\n1. Thông tin quản lý tuân thủ là thông tin về thuế.\n\nĐiều\n4. Nguyên tắc quản lý tuân thủ\nViệc quản lý tuân thủ được thực hiện theo mức độ rủi ro.\n\nĐiều 5. Thu thập thông tin\nCơ quan thuế thu thập thông tin theo quy định.`));

  assert.equal(prepared.official_text.includes("**"), false);
  assert.deepEqual(
    prepared.provisions.filter((provision) => provision.type === "article").map((provision) => provision.identifier),
    ["Điều 3", "Điều 4", "Điều 5"],
  );
  const article3 = prepared.provisions.find((provision) => provision.identifier === "Điều 3");
  const article4 = prepared.provisions.find((provision) => provision.identifier === "Điều 4");
  assert.equal(article3?.heading, "Giải thích từ ngữ");
  assert.match(article3?.official_text ?? "", /^Trong Thông tư này/u);
  assert.equal(article4?.heading, "Nguyên tắc quản lý tuân thủ");
});

test("keeps the last article, signers and numbered appendices distinct across sources", () => {
  const text = `Điều 17. Trách nhiệm thi hành
Các cơ quan thi hành văn bản.
TM. CHÍNH PHỦ
KT. THỦ TƯỚNG PHÓ THỦ TƯỚNG
Lê Tiến Châu
PHỤ LỤC I. Danh mục ngành đào tạo
STT Nhóm ngành
1 Sinh học
2 Toán học
PHỤ LỤC II
Mẫu số 01
ĐƠN ĐỀ NGHỊ`;
  const result = prepareDocumentForPresentation(documentWithText(text));
  assert.equal(result.official_text, text);
  assert.deepEqual(result.provisions.map(({ identifier, presentation_kind }) => [identifier, presentation_kind]), [
    ["Điều 17", undefined], ["Phần ký và nơi nhận", "signature"], ["Phụ lục I", "appendix"], ["Phụ lục II", "form"],
  ]);
  assert.equal(result.provisions[0].official_text, "Các cơ quan thi hành văn bản.");
  assert.match(result.provisions[1].official_text, /^TM\. CHÍNH PHỦ/u);
  assert.match(result.provisions[2].official_text, /^Danh mục ngành đào tạo/u);
  assert.match(result.provisions[3].official_text, /Mẫu số 01/u);
});

test("standalone forms after the signer end the signature, but references inside an article do not", () => {
  const text = `Điều 1. Biểu mẫu
Mẫu số 01/CNKD được dùng khi khai thuế.

Điều 2. Thi hành
KT. BỘ TRƯỞNG
THỨ TRƯỞNG
Cao Anh Tuấn

Mẫu số: 01/TKN-CNKD
(Kèm theo Thông tư số 50/2026/TT-BTC)
CỘNG HOÀ XÃ HỘI CHỦ NGHĨA VIỆT NAM
Độc lập - Tự do - Hạnh phúc
THÔNG BÁO DOANH THU/TỜ KHAI THUẾ NĂM
□ Hộ kinh doanh

Mẫu số: 02/BK-KTBĐS
(Kèm theo Thông tư số 50/2026/TT-BTC

Ngày 13/5/2026 của Bộ trưởng Bộ Tài chính)
Phụ lục
BẢNG KÊ CHI TIẾT CÁ NHÂN CHO THUÊ BẤT ĐỘNG SẢN
[01] Tổ chức khai thuế thay`;
  const { provisions } = prepareDocumentForPresentation(documentWithText(text));
  assert.deepEqual(provisions.map(({ identifier }) => identifier), [
    "Điều 1", "Điều 2", "Phần ký và nơi nhận", "Mẫu số: 01/TKN-CNKD", "Mẫu số: 02/BK-KTBĐS",
  ]);
  assert.match(provisions[0].official_text, /được dùng khi khai thuế/u);
  assert.equal(provisions[2].official_text, "KT. BỘ TRƯỞNG\nTHỨ TRƯỞNG\nCao Anh Tuấn");
  assert.match(provisions[3].official_text, /□ Hộ kinh doanh/u);
  assert.match(provisions[4].official_text, /\[01\] Tổ chức khai thuế thay/u);
});
