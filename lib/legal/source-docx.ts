import JSZip from "jszip";
import { decodeLegalEntities, legalSourceHtmlToText } from "./source-table-text.ts";

function xmlFallback(xml: string) {
  const tokens: string[] = [];
  for (const match of xml.matchAll(/<w:t\b[^>]*>([\s\S]*?)<\/w:t>|<w:(?:br|cr|tab)\b[^>]*\/?\s*>|<\/w:(?:p|tr|tc)>/giu)) {
    if (match[1] != null) tokens.push(decodeLegalEntities(match[1]));
    else tokens.push("\n");
  }
  return tokens.join("").replace(/\n{3,}/gu, "\n\n").trim();
}

export async function extractLegalDocxText(buffer: Buffer) {
  const mammoth = await import("mammoth");
  const read = async (input: Buffer) => {
    const result = await mammoth.convertToHtml({ buffer: input }, {
      ignoreEmptyParagraphs: false,
      convertImage: mammoth.images.imgElement(() => Promise.resolve({ src: "" })),
    });
    return legalSourceHtmlToText(result.value);
  };
  try {
    const text = await read(buffer);
    if (text.length >= 200) return { text, repairedPath: false };
  } catch {
    // Signed government DOCX files can store Windows-style ZIP paths.
  }
  const zip = await JSZip.loadAsync(buffer, { checkCRC32: false });
  const entry = Object.values(zip.files).find((item) => item.name.replace(/\\/gu, "/").replace(/^\/+/, "") === "word/document.xml");
  if (!entry || entry.dir) throw new Error("Không tìm thấy nội dung chính trong DOCX.");
  if (entry.name.includes("\\")) {
    try {
      const repaired = new JSZip();
      for (const file of Object.values(zip.files)) {
        if (!file.dir) repaired.file(file.name.replace(/\\/gu, "/").replace(/^\/+/, ""), file.async("uint8array"));
      }
      const text = await read(await repaired.generateAsync({ type: "nodebuffer" }));
      if (text.length >= 200) return { text, repairedPath: true };
    } catch {
      // The raw main document remains readable if relationships are broken.
    }
  }
  const text = xmlFallback(await entry.async("string"));
  if (text.length < 200) throw new Error("DOCX không chứa đủ nội dung chữ.");
  return { text, repairedPath: true };
}
