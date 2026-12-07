import { allCapsDocumentHeading, likelySignerName } from "../transfer/document-semantics.ts";
import { splitLegalBlocks, type LegalBlock } from "./format.ts";

export type ReaderTable = {
  kind: "table";
  rows: string[][];
  headerRows: number;
  indexColumn: boolean;
  text: string;
  spans?: TableCellSpan[];
};

export type TableCellSpan = { row: number; column: number; rowSpan: number; colSpan: number };

type ReaderText = LegalBlock | {
  kind: "signature-role" | "signer" | "recipients" | "appendix-title" | "appendix-note" | "form-title"
    | "form-code" | "form-date" | "form-note" | "form-field" | "form-choice" | "form-line";
  text: string;
};

type FormPart = { kind: "role" | "date" | "instruction" | "text"; text: string };
type FormColumns = {
  kind: "form-signature" | "form-letterhead";
  columns: { aligned: boolean; parts: FormPart[] }[];
  text: string;
};

export type ReaderBlock = ReaderTable | ReaderText | FormColumns;
export type ReaderSection = "body" | "signature" | "appendix" | "form";

export const SIGNATURE_ROLE_START = /^(?:(?:TM|KT|TL|TUQ|Q)\.\s+[\p{Lu}]|(?:BỘ TRƯỞNG|THỨ TRƯỞNG|THỦ TƯỚNG|PHÓ THỦ TƯỚNG|CHỦ TỊCH(?: QUỐC HỘI)?|PHÓ CHỦ TỊCH|CHÁNH ÁN|VIỆN TRƯỞNG|TỔNG KIỂM TOÁN NHÀ NƯỚC|TỔNG CỤC TRƯỞNG|CỤC TRƯỞNG|GIÁM ĐỐC)(?=\s*$|\s+[\p{Lu}]))/u;
const SIGNATURE_BOUNDARY = new RegExp(`(?:^|\\n|(?<=\\.\\/\\.)[ \\t]+)[ \\t]*(?=${SIGNATURE_ROLE_START.source.slice(1)}|Nơi\\s+nhận\\s*:)`, "mu");
const RECIPIENT_HEADING = /^Nơi\s+nhận\s*:/iu;
const INDEX_HEADER = /^(?:STT|S\.?\s*TT|Số\s+thứ\s+tự)(?:[.:])?(?=\s|$)/iu;
const SEPARATOR_CELL = /^:?-{3,}:?$/u;
const NATIONAL_HEADING = /CỘNG\s+H[ÒO][AÀ]\s+XÃ\s+HỘI\s+CHỦ\s+NGHĨA\s+VIỆT\s+NAM/iu;
const NATIONAL_MOTTO = /Độc\s+lập\s*[-–—]\s*Tự\s+do\s*[-–—]\s*Hạnh\s+phúc/iu;
const FORM_NOTE = /^\(?\s*(?:Kèm theo|Ban hành kèm theo|Theo thông báo|Áp dụng (?:đối với|cho))\s+/iu;
const FORM_MAIN_TITLE = /^(?:ĐƠN|GIẤY|TỜ KHAI|THÔNG BÁO|BẢNG|BIÊN BẢN|PHIẾU|BÁO CÁO|DANH SÁCH|QUYẾT ĐỊNH|VĂN BẢN|HỢP ĐỒNG|ĐỀ NGHỊ|CHỨNG NHẬN)(?=\s|$)/u;
const FORM_ROLE = /(?<![\p{L}])(?:XÁC NHẬN CỦA [\p{Lu}\s/]+?(?=\s+[\p{Lu}][\p{Ll}]|[(:\n]|$)|NHÂN VIÊN ĐẠI LÝ THUẾ|NGƯỜI [\p{Lu}]+(?:[ \t]+[\p{Lu}]+)*(?:\s+hoặc\s+[\p{Lu}\s]+?(?=\s*\(|$))?|(?:TM|KT|TL|TUQ|Q)\.\s+[\p{Lu}]+(?:[ \t]+[\p{Lu}]+)*(?:\s+\(CHỨC VỤ CỦA NGƯỜI KÝ\))?)/u;
const FORM_DATE = /(?:[.…·_]{2,}\s*,\s*)?[Nn]gày\s*[\d.…·_]+\s*tháng\s*[\d.…·_]+\s*năm\s*[\d.…·_]+/u;
const FORM_SIGN_INSTRUCTION = /\(\s*Ký(?=[\s,])[^)]*\)/iu;
const FORM_ROLE_NOTE = /^\(CHỨC VỤ CỦA NGƯỜI KÝ\)$/iu;

export function signatureStart(text: string) {
  const candidates = [
    SIGNATURE_BOUNDARY.exec(text),
    /(?:^|\n|(?<=\.\/\.)[ \t]+)[ \t]*(?=Nơi\s+nhận\s*:)/imu.exec(text),
  ].flatMap((match) => match ? [match.index + match[0].length] : []);
  return candidates.length ? Math.min(...candidates) : -1;
}

const APPENDIX_PREFIX = /^Phụ\s+lục(?:\s+(?:số\s+)?([IVXLCDM]+|\d+[a-z]?)(?=\s|$|[.:–—-]))?(?:[ \t]*[:.–—-])?/iu;

export function appendixHeading(line: string) {
  const match = line.match(APPENDIX_PREFIX);
  if (!match) return null;
  const rest = line.slice(match[0].length).trim();
  const identifier = match[1] ? `Phụ lục ${match[1]}` : "Phụ lục";
  const headingOnSameLine = allCapsDocumentHeading(rest) || (Boolean(match[1]) && /[.:–—-]$/u.test(match[0])) || /^\(?\s*(?:Kèm theo|Ban hành kèm theo|DANH\s+(?:SÁCH|MỤC)|BIỂU\s+MẪU|BẢNG|HƯỚNG\s+DẪN|MẪU\s+SỐ)\b/iu.test(rest);
  if (rest && (!headingOnSameLine || /(?:được sửa đổi|được thay thế|được bãi bỏ|như sau)[.?:]?$/iu.test(rest))) return null;
  return { identifier, rest };
}

export function formHeading(line: string, following: string) {
  const match = line.match(/^(Mẫu\s+(?:số\s*[:.]?\s*\d[\p{L}\d]*(?:[./-][\p{L}\d]+)*|\d+(?:\.\d+)*[a-z]?))(?:\s*[:.–—-]\s*(.+))?$/iu);
  if (!match || line.length > 200) return null;
  const opening = following.trim().split(/\n+/u).slice(0, 7);
  const hasHeader = opening.some((entry) => NATIONAL_HEADING.test(entry) || FORM_MAIN_TITLE.test(entry.trim()))
    || FORM_NOTE.test(opening[0] ?? "");
  if (!hasHeader) return null;
  return { identifier: match[1], rest: "", ...(match[2] ? { heading: match[2] } : {}) };
}

function cellsFrom(line: string, singleColumn = false) {
  if (line.includes("\t")) return line.split("\t").map((cell) => cell.trim());
  const value = line.trim();
  if (!value.includes("|")) return null;
  const source = value.replace(/^\|/u, "").replace(/(?<!\\)\|$/u, "");
  const cells: string[] = [];
  let cell = "";
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index];
    const next = source[index + 1];
    if (char === "\\" && (next === "|" || next === "\\" || next === "n")) {
      cell += next === "n" ? "\n" : next;
      index += 1;
    } else if (char === "|") {
      cells.push(cell.trim());
      cell = "";
    } else cell += char;
  }
  cells.push(cell.trim());
  return cells.length > 1 || singleColumn ? cells : null;
}

function finishTable(rows: string[][], headerRows: number): ReaderTable {
  const indexColumn = INDEX_HEADER.test(rows[0]?.[0] ?? "");
  return {
    kind: "table",
    rows,
    headerRows: headerRows || Number(indexColumn),
    indexColumn,
    text: rows.map((row) => row.filter(Boolean).join(", ")).filter(Boolean).join(". "),
  };
}

function formTableHeaders(table: ReaderTable) {
  if (table.headerRows > 1) return table;
  const [first, ...rest] = table.rows;
  const workHistory = first.length >= 3 && /^Thời gian$/iu.test(first[0]) && /bộ phận|chức danh|công việc/iu.test(first.join(" "));
  if (workHistory) return { ...table, headerRows: 1 };
  if (!table.indexColumn) return table;
  const codes = rest.findIndex((row, index) => index < 2
    && row.filter(Boolean).length >= 2
    && row.filter(Boolean).every((cell) => /^(?:\(\d+\)|\[\d+[a-z]?\])(?:\s*=[\d\s()[\]x×%*+/.-]+)?$/iu.test(cell)));
  return codes < 0 ? table : { ...table, headerRows: codes + 2 };
}

function formSignatureParts(value: string): FormPart[] {
  const occurrences = [
    { kind: "role" as const, match: FORM_ROLE.exec(value) },
    { kind: "date" as const, match: FORM_DATE.exec(value) },
    { kind: "instruction" as const, match: FORM_SIGN_INSTRUCTION.exec(value) },
  ];
  if (!occurrences[0].match || !occurrences.slice(1).some(({ match }) => match)) return [];
  const parts: FormPart[] = [];
  let start = 0;
  for (const { kind, match } of occurrences.sort((a, b) => (a.match?.index ?? Infinity) - (b.match?.index ?? Infinity))) {
    if (!match || match.index < start) continue;
    const before = value.slice(start, match.index).trim();
    if (before) parts.push({ kind: "text", text: before });
    parts.push({ kind, text: match[0].trim() });
    start = match.index + match[0].length;
  }
  const after = value.slice(start).trim();
  if (after) parts.push({ kind: "text", text: after });
  return parts;
}

function formSigningColumns(table: ReaderTable): FormColumns | null {
  if (table.rows.length !== 1 || table.headerRows) return null;
  const cells = table.rows[0].filter(Boolean);
  if (cells.length > 3) return null;
  const columns = cells.map((text) => {
    const parts = formSignatureParts(text);
    return { aligned: parts.length > 0, parts: parts.length ? parts : [{ kind: "text" as const, text }] };
  });
  return columns.some((column) => column.aligned)
    ? { kind: "form-signature", columns, text: cells.join(". ") }
    : null;
}

function readExplicitTable(lines: string[], start: number) {
  const tagged = /^\[TABLE\]$/iu.test(lines[start].trim());
  const first = tagged ? null : cellsFrom(lines[start]);
  if (!tagged && !first) return null;
  const rows: string[][] = [];
  let headerRows = 0;
  let cursor = start + Number(tagged);
  const spanLine = tagged ? lines[cursor]?.trim().match(/^\[SPANS ([\d,;]+)\]$/u) : null;
  if (spanLine) cursor += 1;
  for (; cursor < lines.length; cursor += 1) {
    const line = lines[cursor].trim();
    if (tagged && /^\[\/TABLE\]$/iu.test(line)) break;
    if (!line && (tagged || cellsFrom(lines[cursor + 1] ?? ""))) continue;
    const cells = cellsFrom(lines[cursor], tagged);
    if (!cells) break;
    if (cells.every((cell) => SEPARATOR_CELL.test(cell))) headerRows = rows.length;
    else rows.push(cells);
  }
  if (tagged && !/^\[\/TABLE\]$/iu.test(lines[cursor]?.trim() ?? "")) return null;
  if (!rows.length || (!tagged && rows.length < 2)) return null;
  if (!tagged && rows.some((row) => row.length !== rows[0].length)) return null;
  if (!tagged && lines[start].includes("\t") && !headerRows && !INDEX_HEADER.test(rows[0]?.[0] ?? "")) {
    const header = rows[0].join(" ");
    const familiarHeading = /(?:nhóm ngành|mã (?:ngành|số)|nội dung|ghi chú|mức (?:thu|chi)|đơn vị|tên (?:chỉ tiêu|ngành|mặt hàng))/iu.test(header);
    if (!familiarHeading && (rows[0].length < 3 || rows.length < 3)) return null;
    if (familiarHeading) headerRows = 1;
  }
  const block = finishTable(rows, headerRows);
  if (spanLine) {
    const covered = new Set<string>();
    block.spans = spanLine[1].split(";").flatMap((entry) => {
      const [row, column, rowSpan, colSpan, ...extra] = entry.split(",").map(Number);
      if (extra.length || !(rowSpan > 0 && colSpan > 0) || (rowSpan === 1 && colSpan === 1)
        || row + rowSpan > rows.length || column + colSpan > rows[row]?.length) return [];
      const cells = Array.from({ length: rowSpan }, (_, y) => Array.from({ length: colSpan }, (_, x) => [row + y, column + x])).flat();
      if (cells.some(([y, x], index) => covered.has(`${y}:${x}`) || (index > 0 && Boolean(rows[y][x])))) return [];
      for (const [y, x] of cells) covered.add(`${y}:${x}`);
      return [{ row, column, rowSpan, colSpan }];
    });
  }
  return { block, end: cursor + Number(tagged) };
}

function readFlatIndexTable(lines: string[], start: number) {
  const heading = lines[start].trim().match(/^((?:STT|S\.?\s*TT|Số\s+thứ\s+tự)[:.]?)\s+(.+)$/iu);
  if (!heading || heading[2].length > 140) return null;
  const rows: string[][] = [[heading[1], heading[2]]];
  let previousNumber: number | null = null;
  let cursor = start + 1;
  let end = cursor;
  for (; cursor < lines.length; cursor += 1) {
    const line = lines[cursor].trim();
    if (!line) continue;
    const row = line.match(/^(\d{1,4})\s+(\S.*)$/u);
    if (!row || (previousNumber != null && Number(row[1]) !== previousNumber + 1)) break;
    previousNumber = Number(row[1]);
    rows.push([row[1], row[2]]);
    end = cursor + 1;
  }
  return rows.length >= 3 ? { block: finishTable(rows, 1), end } : null;
}

function recipientLines(value: string) {
  return value.split(/\n+|(?<=;)\s+|\s+(?=[–—-]\s+(?:[\p{Lu}]|\d))|\s+(?=Lưu\s*:)/u)
    .map((line) => line.trim()).filter(Boolean);
}

function signatureBlocks(value: string): ReaderBlock[] {
  const parts = value
    .replace(/(?<=\S)[ \t]+(?=(?:Nơi\s+nhận\s*:|(?:KT|TM|TL|TUQ|Q)\.\s+[\p{Lu}]))/gu, "\n")
    .trim().split(/\n+/u).map((line) => line.trim()).filter(Boolean);
  const blocks: ReaderBlock[] = [];
  let recipients = false;
  for (const part of parts) {
    if (RECIPIENT_HEADING.test(part)) recipients = true;
    if (SIGNATURE_ROLE_START.test(part) || /^\(?Đã ký\)?$/iu.test(part)) {
      recipients = false;
      const roles = part.replace(/(?<=[\p{Lu}])\s+(?=(?:PHÓ THỦ TƯỚNG|THỨ TRƯỞNG|PHÓ CHỦ TỊCH)(?:\s|$))/gu, "\n").split("\n");
      for (const role of roles) {
        const name = role.match(/(?:^|\s)([\p{Lu}][\p{Ll}]+(?:\s+[\p{Lu}][\p{Ll}]+){1,6})$/u);
        if (name && likelySignerName(name[1]) && name.index) {
          blocks.push({ kind: "signature-role", text: role.slice(0, name.index).trim() });
          blocks.push({ kind: "signer", text: name[1] });
        } else blocks.push({ kind: "signature-role", text: role });
      }
    } else if (recipients) {
      blocks.push(...recipientLines(part).map((text) => ({ kind: "recipients" as const, text })));
    } else {
      blocks.push({ kind: "signer", text: part });
    }
  }
  return blocks;
}

function attachmentNote(lines: string[], index: number) {
  let text = lines[index].trim();
  let end = index;
  while (text.startsWith("(") && !text.endsWith(")") && end - index < 6 && end + 1 < lines.length) {
    const next = lines[end + 1].trim();
    if (INDEX_HEADER.test(next) || cellsFrom(next) || /^\[|^Phụ lục|^Mẫu/iu.test(next)) break;
    if (next) text += " " + next;
    end += 1;
    if (next.endsWith(")")) return { text, end };
  }
  return { text: lines[index].trim(), end: index };
}

function formBlocks(lines: string[]): ReaderBlock[] {
  const blocks: ReaderBlock[] = [];
  const nationalIndex = lines.findIndex((line, index) => index < 18 && NATIONAL_HEADING.test(line));
  let hasTitle = false;

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index].trim();
    if (!line || /^[_─━–—-]{3,}$/u.test(line)) continue;
    const table = readExplicitTable(lines, index) ?? readFlatIndexTable(lines, index);
    if (table) {
      blocks.push(formSigningColumns(table.block) ?? formTableHeaders(table.block));
      index = table.end - 1;
      continue;
    }
    if (!hasTitle && (formHeading(line, lines.slice(index + 1, index + 10).join("\n")) || /^Phụ lục$/iu.test(line))) {
      blocks.push({ kind: "form-code", text: line });
      continue;
    }
    const national = NATIONAL_HEADING.exec(line);
    if (national && index === nationalIndex) {
      const authorities: FormPart[] = [];
      while (blocks.at(-1)?.kind === "form-line" && allCapsDocumentHeading(blocks.at(-1)!.text)) {
        authorities.unshift({ kind: "role", text: blocks.pop()!.text });
      }
      const prefix = line.slice(0, national.index).trim();
      if (prefix) authorities.push({ kind: "role", text: prefix });
      const parts: FormPart[] = [{ kind: "role", text: national[0] }];
      const after = line.slice(national.index + national[0].length).trim();
      const next = lines.findIndex((entry, cursor) => cursor > index && Boolean(entry.trim()));
      const mottoLine = after || lines[next]?.trim() || "";
      const motto = NATIONAL_MOTTO.exec(mottoLine);
      if (motto?.index === 0) {
        parts.push({ kind: "text", text: motto[0] });
        const remainder = mottoLine.slice(motto[0].length).trim();
        if (remainder) parts.push({ kind: FORM_DATE.test(remainder) ? "date" : "text", text: remainder });
        if (!after) index = next;
      } else if (after) parts.push({ kind: "text", text: after });
      const columns = authorities.length
        ? [{ aligned: true, parts: authorities }, { aligned: true, parts }]
        : [{ aligned: true, parts }];
      blocks.push({ kind: "form-letterhead", columns, text: columns.flatMap((column) => column.parts.map((part) => part.text)).join(". ") });
      continue;
    }
    if ((nationalIndex < 0 || index > nationalIndex) && !hasTitle && FORM_MAIN_TITLE.test(line) && allCapsDocumentHeading(line)) {
      const title = [line];
      while (index + 1 < lines.length) {
        const next = index + (lines[index + 1].trim() ? 1 : 2);
        const continuation = lines[next]?.trim() ?? "";
        if (!allCapsDocumentHeading(continuation) || !/^\p{Lu}/u.test(continuation) || FORM_ROLE.test(continuation)) break;
        title.push(continuation);
        index = next;
      }
      blocks.push({ kind: "form-title", text: title.join(" ") });
      hasTitle = true;
      continue;
    }
    const nextLines = lines.slice(index + 1, index + 7).filter((entry) => entry.trim()).slice(0, 2);
    const signingContinuation = nextLines[0]?.trim() ?? "";
    const hasSignatureOnNextLine = FORM_ROLE.exec(line)?.index === 0
      && (FORM_SIGN_INSTRUCTION.test(signingContinuation) || FORM_ROLE_NOTE.test(signingContinuation));
    const lastSigningLine = hasSignatureOnNextLine && FORM_ROLE_NOTE.test(signingContinuation)
      && FORM_SIGN_INSTRUCTION.test(nextLines[1] ?? "") ? nextLines[1] : nextLines[0];
    const signatureEnd = hasSignatureOnNextLine ? lines.indexOf(lastSigningLine, index + 1) : index;
    const signingText = lines.slice(index, signatureEnd + 1).map((entry) => entry.trim()).filter(Boolean).join(" ");
    const signing = formSignatureParts(signingText);
    if (signing.length && signing[0].kind !== "text") {
      blocks.push({ kind: "form-signature", columns: [{ aligned: true, parts: signing }], text: signingText });
      index = signatureEnd;
    } else if (FORM_NOTE.test(line) || /^\((?:ghi|chú thích|đơn vị tính)(?=\s|:)/iu.test(line)) {
      const note = attachmentNote(lines, index);
      blocks.push({ kind: "form-note", text: note.text });
      index = note.end;
    } else if (FORM_DATE.exec(line)?.[0] === line) {
      blocks.push({ kind: "form-date", text: line });
    } else if (/^[□☐☑☒▫▪]\s*/u.test(line)) {
      blocks.push({ kind: "form-choice", text: line });
    } else {
      blocks.push({ kind: /^(?:\d+[.)]|\[\d+[a-z]?\])\s*/iu.test(line) ? "form-field" : "form-line", text: line });
    }
  }
  return blocks;
}

export function buildLegalReaderBlocks(value: string, section: ReaderSection = "body"): ReaderBlock[] {
  if (section === "signature") return signatureBlocks(value);

  const lines = value.replace(/\r\n?/gu, "\n").split("\n");
  if (section === "form") return formBlocks(lines);
  const blocks: ReaderBlock[] = [];
  let body: string[] = [];
  let atAppendixOpening = section === "appendix";
  let formHeadingPending = false;
  const flush = () => {
    if (body.some((line) => line.trim())) blocks.push(...splitLegalBlocks(body.join("\n"), section === "body"));
    body = [];
  };
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index].trim();
    if (!line) { body.push(""); continue; }
    const table = readExplicitTable(lines, index) ?? readFlatIndexTable(lines, index);
    if (table) {
      flush();
      blocks.push(table.block);
      atAppendixOpening = false;
      formHeadingPending = false;
      index = table.end - 1;
      continue;
    }
    if (section === "appendix") {
      if (/^[_─━–—-]{3,}$/u.test(line)) continue;
      if (/^Mẫu\s+số\s*[:.]?\s*[\d\p{Lu}]/iu.test(line) && line.length <= 180) {
        flush();
        blocks.push({ kind: "form-title", text: line });
        formHeadingPending = true;
        continue;
      }
      if (/^\(?\s*(?:Kèm theo|Ban hành kèm theo)\s+/iu.test(line)) {
        flush();
        const note = attachmentNote(lines, index);
        blocks.push({ kind: "appendix-note", text: note.text });
        index = note.end;
        atAppendixOpening = false;
        continue;
      }
      const heading = /^(?:DANH\s+(?:SÁCH|MỤC)|BẢNG|BIỂU\s+MẪU|HƯỚNG\s+DẪN|BÁO\s+CÁO|ĐƠN)\b/iu.test(line);
      const openingTitle = atAppendixOpening && /^\p{Lu}/u.test(line) && !/[.;:]$/u.test(line) && line.length <= 240;
      if (openingTitle || (formHeadingPending && heading)) {
        flush();
        const [title, note] = line.split(/\s+(?=\(Kèm theo\s+)/iu, 2);
        blocks.push({ kind: "appendix-title", text: title });
        if (note) blocks.push({ kind: "appendix-note", text: note.replace(/\s+[_─━–—-]{3,}$/u, "") });
        atAppendixOpening = false;
        formHeadingPending = false;
        continue;
      }
      atAppendixOpening = false;
    }
    body.push(lines[index]);
  }
  flush();
  return blocks;
}
