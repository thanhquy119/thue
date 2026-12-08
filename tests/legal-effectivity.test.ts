import assert from "node:assert/strict";
import test from "node:test";
import { inactiveLegalStatus, knownInactiveLegalNumber, legalStatusOnDate, officialEffectivityFromFields, vietnamLegalDate } from "../lib/legal/legal-effectivity.ts";
import { extractExactLegalNumber } from "../lib/legal/durable-document-lookup-core.ts";
import { parseOfficialEffectivityPage, registryResultUrls } from "../lib/legal/official-effectivity-pages.ts";
import { extractSearchHint } from "../lib/legal/query.ts";
import { discoverLatestGovernmentTaxDocuments, parseLatestGazetteTaxDocuments, parseLatestGovernmentTaxDocuments } from "../lib/legal/latest-government-tax-feed.ts";

test("status uses explicit identity metadata and Vietnam dates at the midnight boundary", () => {
  const fields = officialEffectivityFromFields("| Hiệu lực: Còn hiệu lực | Ngày có hiệu lực | 01/01/2025 | Ngày hết hiệu lực | 01/12/2026 |");
  assert.equal(vietnamLegalDate(new Date("2026-11-30T17:00:00Z")), "2026-12-01");
  assert.equal(legalStatusOnDate(fields, vietnamLegalDate(new Date("2026-11-30T16:59:59Z"))), "effective");
  assert.equal(legalStatusOnDate(fields, vietnamLegalDate(new Date("2026-11-30T17:00:00Z"))), "expired");
  assert.equal(knownInactiveLegalNumber("38/2019/QH14", "2026-06-30"), false);
  assert.equal(knownInactiveLegalNumber("38/2019/QH14", "2026-07-01"), true);
  assert.equal(knownInactiveLegalNumber("86/2024/TT-BTC", "2026-06-30"), false);
  assert.equal(knownInactiveLegalNumber("86/2024/TT-BTC", "2026-07-01"), true);
  assert.equal(knownInactiveLegalNumber("90/2026/TT-BTC", "2026-07-01"), false);
});

test("start dates and repeal clauses about another document do not certify status", () => {
  const fields = officialEffectivityFromFields("| Ngày hiệu lực: 01/01/2026 | Trích yếu: Bãi bỏ toàn bộ Thông tư 89/2017/TT-BTC | ");
  assert.equal(legalStatusOnDate(fields, "2026-12-01"), "unknown");
  assert.equal(officialEffectivityFromFields("Hiệu lực: Hết hiệu lực toàn bộ | Ngày có hiệu lực: 01/01/2025").status, "expired");
  assert.equal(inactiveLegalStatus(officialEffectivityFromFields("Hiệu lực | Ngưng hiệu lực toàn bộ").status), true);
  const partial = officialEffectivityFromFields("Hiệu lực: Hết hiệu lực một phần | Ngày hết hiệu lực | 01/01/2025");
  assert.equal(legalStatusOnDate(partial, "2026-12-01"), "partially_effective");
});

test("recognizes administrative and consolidated numbers without confusing an invoice date with a reference", () => {
  assert.equal(extractExactLegalNumber("Quyết định 2551/QD-BTC đính chính thông tư"), "2551/QĐ-BTC");
  assert.equal(extractExactLegalNumber("54/VBHN-VPQH"), "54/VBHN-VPQH");
  assert.equal(extractExactLegalNumber("77/1998/TT-BTC"), "77/1998/TT-BTC");
  assert.equal(extractExactLegalNumber("Lập hóa đơn ngày 05/12/2026"), null);
  assert.equal(extractSearchHint("55/2026/QH16").asksQuestion, false);
  assert.equal(extractSearchHint("Tìm nghị định về hóa đơn điện tử").asksQuestion, false);
  assert.equal(extractSearchHint("Xem hộ kinh doanh có phải nộp thuế không?").asksQuestion, true);
});

test("scopes Government and Gazette publications to their own listing entry", () => {
  const government = parseLatestGovernmentTaxDocuments(`
    <div><span>17/2026/NĐ-CP</span><a href="/?docid=17">Quy định trưng bày triển lãm</a></div>
    <div><span>18/2026/NĐ-CP</span><span>Ngày ban hành: 30/11/2026</span><a href="/?docid=18">Quy định về thuế</a></div>
  `);
  assert.deepEqual(government.map((item) => [item.number, item.issuedDate]), [["18/2026/NĐ-CP", "2026-11-30"]]);
  const gazette = parseLatestGazetteTaxDocuments(`
    <a href="/van-ban/quyet-dinh-2551.htm">Quyết định số 2551/QĐ-BTC đính chính thông tư về thuế</a>
    <p>[Ban hành: 15/09/2026] [Hiệu lực: 16/09/2026]</p>
    <a href="/van-ban/quyet-dinh-2552.htm">Quyết định số 2552/QĐ-BTC về đào tạo</a>
    <p>[Ban hành: 20/09/2026] [Hiệu lực: 20/09/2026]</p>
  `, "https://congbao.chinhphu.vn/van-ban-dang-cong-bao");
  assert.deepEqual(gazette.map((item) => [item.number, item.issuedDate, item.effectiveDate]), [["2551/QĐ-BTC", "2026-09-15", "2026-09-16"]]);
});

test("reads registry attributes only after matching the record's own identifier", () => {
  const url = "https://vbpl.moj.gov.vn/TW/Pages/vbpq-thuoctinh.aspx?ItemID=123";
  const html = `<h2>Thông tư 10/2020/TT-BTC</h2><ul><li>Hiệu lực: Hết hiệu lực toàn bộ</li>
    <li>Ngày có hiệu lực: 01/01/2020</li></ul><table><tr><td>Số, ký hiệu</td><td>10/2020/TT-BTC</td></tr></table>`;
  assert.equal(parseOfficialEffectivityPage(html, "10/2020/TT-BTC", url)?.status, "expired");
  assert.equal(parseOfficialEffectivityPage(html.replace("<td>10/", "<td>11/"), "10/2020/TT-BTC", url), null);
  assert.equal(parseOfficialEffectivityPage(html, "10/2020/TT-BYT", url), null);
  assert.deepEqual(registryResultUrls(`
    <a href="/TW/Pages/vbpq-toanvan.aspx?ItemID=12">Thông tư 10/2020/TT-BYT</a>
    <a href="//example.com/TW/Pages/vbpq-toanvan.aspx?ItemID=13">Thông tư 10/2020/TT-BTC</a>
    <a href="/TW/Pages/vbpq-toanvan.aspx?ItemID=123&amp;Keyword=TT-BTC">Thông tư 10/2020/TT-BTC</a>
  `, "10/2020/TT-BTC"), [url, "https://vbpl.moj.gov.vn/TW/Pages/vbpq-thuoctinh.aspx?ItemID=12"]);
});

test("the live feed sends valid HTTP headers before processing Gazette rows", async (context) => {
  context.mock.method(globalThis, "fetch", async (input: string, init: RequestInit) => {
    assert.doesNotThrow(() => new Headers(init.headers));
    return new Response(input.includes("congbao.chinhphu.vn")
      ? '<a href="/van-ban/thong-tu-155.htm">Thông tư số 155/2026/TT-BTC về thuế</a><p>Ban hành: 15/11/2026</p>' : "");
  });
  const recent = await discoverLatestGovernmentTaxDocuments();
  assert.ok(recent.some((entry) => entry.number === "155/2026/TT-BTC"));
});
