// Adapters: evidence files (through server/storage.js) and the rule-based intake pre-fill.
import crypto from "node:crypto";
import { z } from "zod";
import { putObject, getObject } from "./storage";
import { AppError } from "./errors";

const EXT = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "application/pdf": "pdf" };
const TYPE_OF = Object.fromEntries(Object.entries(EXT).map(([k, v]) => [v, k]));
export const EVIDENCE_KEY = /^[0-9a-f-]{36}\.(jpg|png|webp|pdf)$/;
const ALLOWED = { "image/jpeg": [0xff, 0xd8, 0xff], "image/png": [0x89, 0x50, 0x4e, 0x47] };
export const MAX_UPLOAD_BYTES = 3 * 1024 * 1024;

function sniff(buf) {
  for (const [mime, sig] of Object.entries(ALLOWED)) if (sig.every((b, i) => buf[i] === b)) return mime;
  if (buf.length > 12 && buf.slice(0, 4).toString() === "RIFF" && buf.slice(8, 12).toString() === "WEBP")
    return "image/webp";
  if (buf.length > 5 && buf.slice(0, 5).toString() === "%PDF-") return "application/pdf";
  return null;
}

// Private evidence storage through server/storage.js (local disk or an S3-compatible bucket).
// PDFs are accepted only for verification documents (licences are often scanned to PDF).
export async function putEvidence(buffer, declaredType, { allowPdf = false, key: fixedKey } = {}) {
  if (buffer.length > MAX_UPLOAD_BYTES) throw new AppError("FILE_TOO_LARGE", "File must be 3 MB or smaller", 413);
  const type = sniff(buffer);
  const okType = type && (type !== "application/pdf" || allowPdf);
  if (!okType || (declaredType && declaredType !== type))
    throw new AppError(
      "FILE_TYPE",
      allowPdf ? "Only JPEG, PNG, WebP or PDF files are accepted" : "Only JPEG, PNG or WebP images are accepted",
      415,
    );
  const ext = EXT[type];
  const key = fixedKey || `${crypto.randomUUID()}.${ext}`;
  await putObject(key, buffer, type);
  return { key, type };
}

export async function getEvidence(key) {
  if (!EVIDENCE_KEY.test(key)) throw new AppError("NOT_FOUND", "Not found", 404);
  const type = TYPE_OF[key.split(".").pop()];
  try {
    return { type, body: await getObject(key) };
  } catch {
    throw new AppError("NOT_FOUND", "Not found", 404);
  }
}

export const evidenceType = (key) => TYPE_OF[String(key).split(".").pop()];

// ---- Intake pre-fill: natural language -> structured DRAFT fields ----
// The output only pre-fills a form that the donor reviews. It is validated, and it can never
// approve food safety, change inventory, or advance a lifecycle state.
export const ExtractedSchema = z.object({
  mealsTotal: z.number().int().min(1).max(5000).optional(),
  dietary: z.enum(["veg", "nonveg", "jain", "mixed"]).optional(),
  storage: z.enum(["hot_held", "ambient", "refrigerated"]).optional(),
  packaging: z.enum(["sealed", "covered_containers", "open"]).optional(),
  tempC: z.number().min(-30).max(120).optional(),
  hoursSincePrep: z.number().min(0).max(48).optional(),
  allergens: z.array(z.string().max(40)).max(12).optional(),
  title: z.string().max(120).optional(),
});

const DEV_NUM = { "०": 0, "१": 1, "२": 2, "३": 3, "४": 4, "५": 5, "६": 6, "७": 7, "८": 8, "९": 9 };
export function extractWithRules(text) {
  const t = text.replace(/[०-९]/g, (d) => DEV_NUM[d]).toLowerCase();
  const out = {};
  const meals =
    t.match(/(\d{1,4})\s*(meals?|plates?|thali|थाली|थालियाँ|प्लेट|log|लोग|खाना|packets?|people|servings?)/) ||
    t.match(/(\d{1,4})\s*(?:के लिए|लोगों)/);
  if (meals) out.mealsTotal = Number(meals[1]);
  if (/non[- ]?veg|चिकन|मटन|नॉन/.test(t)) out.dietary = "nonveg";
  else if (/jain|जैन/.test(t)) out.dietary = "jain";
  else if (/\bveg|वेज|शाकाहारी|शुद्ध/.test(t)) out.dietary = "veg";
  if (/hot|गरम|गर्म/.test(t)) out.storage = "hot_held";
  else if (/fridge|refrigerat|chilled|ठंडा|फ्रिज/.test(t)) out.storage = "refrigerated";
  else if (/room temp|ambient/.test(t)) out.storage = "ambient";
  if (/sealed|packed|पैक/.test(t)) out.packaging = "sealed";
  else if (/covered|ढका|container|डिब्बे/.test(t)) out.packaging = "covered_containers";
  const temp = t.match(/(\d{1,3})\s*(?:°|degrees?|deg|डिग्री)\s*c?/);
  if (temp) out.tempC = Number(temp[1]);
  const hrs = t.match(/(\d{1,2}(?:\.\d)?)\s*(?:hours?|hrs?|घंटे)\s*(?:ago|पहले)/);
  if (hrs) out.hoursSincePrep = Number(hrs[1]);
  const al = [];
  for (const [k, v] of [
    ["nut", "nuts"],
    ["peanut", "peanuts"],
    ["milk", "milk"],
    ["dairy", "milk"],
    ["gluten", "gluten"],
    ["wheat", "gluten"],
    ["egg", "egg"],
    ["soy", "soy"],
  ])
    if (t.includes(k) && !al.includes(v)) al.push(v);
  if (al.length) out.allergens = al;
  return out;
}

export async function extractDonation(text, mode) {
  if (mode === "live" && process.env.AI_DRIVER === "bedrock" && process.env.BEDROCK_MODEL_ID) {
    try {
      const { BedrockRuntimeClient, ConverseCommand } = await import("@aws-sdk/client-bedrock-runtime");
      const res = await new BedrockRuntimeClient({ maxAttempts: 1 }).send(
        new ConverseCommand({
          modelId: process.env.BEDROCK_MODEL_ID,
          system: [
            {
              text: "Extract surplus-food donation fields from the user's Hindi/English text. Reply with ONLY compact JSON using keys: mealsTotal(int), dietary(veg|nonveg|jain|mixed), storage(hot_held|ambient|refrigerated), packaging(sealed|covered_containers|open), tempC(number), hoursSincePrep(number), allergens(string[]), title(string). Omit unknown keys. Never infer safety.",
            },
          ],
          messages: [{ role: "user", content: [{ text }] }],
          inferenceConfig: { maxTokens: 300, temperature: 0 },
        }),
        { abortSignal: AbortSignal.timeout(8000) },
      );
      const raw = res.output?.message?.content?.[0]?.text || "{}";
      const parsed = ExtractedSchema.safeParse(JSON.parse(raw.slice(raw.indexOf("{"), raw.lastIndexOf("}") + 1)));
      if (parsed.success && Object.keys(parsed.data).length) return { source: "bedrock", fields: parsed.data };
    } catch {
      /* fall through to rules */
    }
  }
  return { source: "rules", fields: ExtractedSchema.parse(extractWithRules(text)) };
}
