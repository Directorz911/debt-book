// อ่านข้อมูลจากรูปสัญญากู้ยืม (ลายมือภาษาไทย) ด้วย Claude แล้วคืนเป็น JSON
// ต้องตั้ง secret ชื่อ ANTHROPIC_API_KEY ใน Supabase > Edge Functions > Secrets ก่อนจึงจะใช้งานได้
import { createClient } from "npm:@supabase/supabase-js@2";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

const PROMPT = `นี่คือรูปถ่ายหนังสือสัญญากู้ยืมเงินภาษาไทย ซึ่งมักกรอกด้วยลายมือ อ่านแล้วตอบเป็น JSON อย่างเดียว ไม่มีข้อความอื่น ตามรูปแบบนี้
{"contract_date":"YYYY-MM-DD หรือ null","lender_name":"ชื่อผู้ให้กู้ (เจ้าของเงิน) หรือ null","borrower_name":"ชื่อผู้กู้ หรือ null","principal":ตัวเลขจำนวนเงินกู้เป็นบาท หรือ null,"interest_rate":ตัวเลขร้อยละ หรือ null,"interest_period":"month หรือ year หรือ null","installment_amount":ตัวเลขยอดที่ตกลงส่งต่องวดหรือต่อเดือนเป็นบาท (เช่น เดือนละ 1800) หรือ null,"collateral":"หลักประกันแบบสั้น ๆ หรือ null","unsure":["ชื่อ key ภาษาอังกฤษของช่องที่อ่านไม่ชัด"]}
กติกา: วันที่ในเอกสารไทยเป็น พ.ศ. ให้แปลงเป็น ค.ศ. โดยลบ 543 ก่อนใส่ใน contract_date. ชื่อให้คงคำนำหน้าตามเอกสาร. ถ้าช่องไหนอ่านไม่ออกให้ใส่ null อย่าเดา และถ้าไม่มั่นใจให้ใส่ชื่อช่องนั้นใน unsure. ถ้ารูปนี้ไม่ใช่สัญญากู้ยืม ให้ทุกช่องเป็น null. ตอบสั้นที่สุด ห้ามอธิบายเพิ่ม ห้ามใส่ code block.`;

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "method" }, 405);
  try {
    const key = Deno.env.get("ANTHROPIC_API_KEY");
    if (!key) return json({ error: "not_configured" });

    const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, {
      global: { headers: { Authorization: req.headers.get("Authorization") ?? "" } },
    });
    const { data: u } = await sb.auth.getUser();
    if (!u?.user) return json({ error: "unauthorized" }, 401);

    const { image, mediaType } = await req.json();
    if (typeof image !== "string" || image.length < 100 || image.length > 7_000_000) return json({ error: "bad_image" });
    if (!["image/jpeg", "image/png", "image/webp", "image/gif"].includes(mediaType)) return json({ error: "bad_type" });

    // จำกัดจำนวนครั้งต่อวันต่อบัญชี กันค่าใช้จ่ายบานปลาย
    const { data: allowed, error: limErr } = await sb.rpc("debtbook_ai_use");
    if (limErr) return json({ error: "limit_check_failed" });
    if (!allowed) return json({ error: "daily_limit" });

    const r = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: { "x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json" },
      body: JSON.stringify({
        model: Deno.env.get("DEBTBOOK_AI_MODEL") ?? "claude-sonnet-5-6",
        max_tokens: 2000,
        messages: [{ role: "user", content: [
          { type: "image", source: { type: "base64", media_type: mediaType, data: image } },
          { type: "text", text: PROMPT },
        ] }],
      }),
    });
    if (!r.ok) {
      console.error("anthropic error", r.status, (await r.text()).slice(0, 300));
      return json({ error: r.status === 401 ? "bad_key" : r.status === 429 ? "busy" : "ai_error" });
    }
    const out = await r.json();
    const text: string = (out.content ?? []).filter((c: { type: string }) => c.type === "text").map((c: { text: string }) => c.text).join("");
    console.log("read-contract", "stop:", out.stop_reason, "chars:", text.length, "out_tokens:", out.usage?.output_tokens);
    const m = text.match(/\{[\s\S]*\}/);
    if (!m) return json({ error: out.stop_reason === "max_tokens" ? "cut_off" : "unreadable" });
    try { return json({ result: JSON.parse(m[0]) }); } catch (_e) { return json({ error: "unreadable" }); }
  } catch (e) {
    console.error(e);
    return json({ error: "failed" });
  }
});
