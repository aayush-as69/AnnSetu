// One PDF helper for receipts, impact reports and monthly statements.
import PDFDocument from "pdfkit";

export function pdfBuffer(build, { margin = 48, size = "A4", info, compress = true } = {}) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ margin, size, info, compress });
    const chunks = [];
    doc.on("data", (c) => chunks.push(c));
    doc.on("error", reject);
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    try {
      build(doc);
      doc.end();
    } catch (err) {
      reject(err);
    }
  });
}
