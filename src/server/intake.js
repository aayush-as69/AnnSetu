// Donation intake pre-fill: free text in English or Hindi -> structured DRAFT fields, by rules,
// or by Amazon Bedrock when AI_DRIVER=bedrock in live mode (falling back to rules on any error).
import { z } from "zod";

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
