// ============================================================
// อ่านสลิปโอนเงินในเครื่อง (ฟรี) ด้วย Tesseract.js + ตัวแยกข้อมูลสลิปไทย
// รูปไม่ถูกส่งออกจากเครื่อง ยกเว้นไฟล์ภาษาที่ดาวน์โหลดครั้งแรก (~15 MB แล้วเก็บแคช)
//
// v3: อ่านแบบแบ่งงาน แทนการอ่านทั้งใบซ้ำหลายรอบ
//   1. QR บนสลิป            → เลขที่รายการและธนาคาร (ตรงเป๊ะ ไม่ต้องพึ่ง OCR)
//   2. รอบข้อความ (ไทย+อังกฤษ) → วันที่ เวลา ชื่อ บันทึกช่วยจำ และยอดเงินตามป้ายกำกับ
//   3. รอบตัวเลข (อังกฤษอย่างเดียว ทำงานพร้อมกันในอีกเธรด) บนรูปที่ลบลายพื้นหลังแล้ว → ยอดเงินอีกความเห็น
//   4. ตัดสินยอดเงินจากการยืนยันข้ามรอบ ถ้าขัดกันจึงอ่านเพิ่ม 1 รอบ
//   5. วันที่/เวลาตรวจกับที่ฝังอยู่ในเลขที่รายการ (กันอ่านปีหรือเดือนผิด)
// ============================================================
(function (root) {
  "use strict";

  const TH_DIGITS = "๐๑๒๓๔๕๖๗๘๙";
  const MONTHS = [
    ["ม.ค", "มกราคม", "jan"], ["ก.พ", "กุมภาพันธ์", "feb"], ["มี.ค", "มีนาคม", "mar"],
    ["เม.ย", "เมษายน", "apr"], ["พ.ค", "พฤษภาคม", "may"], ["มิ.ย", "มิถุนายน", "jun"],
    ["ก.ค", "กรกฎาคม", "jul"], ["ส.ค", "สิงหาคม", "aug"], ["ก.ย", "กันยายน", "sep"],
    ["ต.ค", "ตุลาคม", "oct"], ["พ.ย", "พฤศจิกายน", "nov"], ["ธ.ค", "ธันวาคม", "dec"]
  ];
  const BANKS = [
    [/k\s*plus|กสิกร|kasikorn|kbank|make\s*by\s*kbank/i, "กสิกรไทย"],
    [/scb|ไทยพาณิชย์|siam\s*commercial|easy\s*app/i, "ไทยพาณิชย์"],
    [/krungthai|กรุงไทย|ktb|เป๋าตัง/i, "กรุงไทย"],
    [/bangkok\s*bank|กรุงเทพ|bualuang|bbl/i, "กรุงเทพ"],
    [/krungsri|กรุงศรี|kma|bay\b/i, "กรุงศรี"],
    [/ttb|ทหารไทยธนชาต|tmbthanachart/i, "ttb"],
    [/ออมสิน|gsb|mymo/i, "ออมสิน"],
    [/ธ\.?ก\.?ส|baac/i, "ธ.ก.ส."],
    [/uob/i, "UOB"], [/cimb/i, "CIMB"], [/kkp|เกียรตินาคิน/i, "KKP"],
    [/truemoney|ทรูมันนี่/i, "TrueMoney"], [/shopee\s*pay/i, "ShopeePay"],
    [/promptpay|พร้อมเพย์|พรอมเพย/i, "พร้อมเพย์"]
  ];
  const CATEGORY_HINTS = [
    [/ข้าว|อาหาร|ร้าน|ก๋วยเตี๋ยว|กาแฟ|cafe|coffee|ชา|หมูกระทะ|ชาบู|บุฟเฟ่ต์|food|grab\s*food|lineman|line\s*man|kfc|mcdonald|starbucks|amazon\s*cafe|ส้มตำ|ขนม|เบเกอรี่/i, "food"],
    [/ไฟฟ้า|กฟน|กฟภ|ประปา|กปน|กปภ|ais|true\s*move|dtac|3bb|internet|อินเทอร์เน็ต|ค่าเน็ต|ค่าโทร|บิล|bill|ค่าน้ำ|ค่าไฟ|ผ่อน|บัตรเครดิต|ประกัน/i, "bills"],
    [/grab|bolt|bts|mrt|แท็กซี่|taxi|น้ำมัน|ptt|ปตท|บางจาก|shell|caltex|ทางด่วน|easy\s*pass|m-?flow|ที่จอดรถ/i, "transport"],
    [/7-?eleven|เซเว่น|lotus|โลตัส|big\s*c|บิ๊กซี|makro|แม็คโคร|shopee|lazada|central|เซ็นทรัล|ช้อป|ซื้อ|watsons|tops|มาร์ท|mart/i, "shopping"],
    [/ค่าเช่า|หอ|คอนโด|นิติ|ส่วนกลาง|rent/i, "home"],
    [/โรงพยาบาล|รพ\.|คลินิก|ร้านยา|pharmacy|ยา|หมอ|ทันต/i, "health"],
    [/netflix|spotify|youtube|disney|หนัง|major|sf\s*cinema|เกม|game|steam|คอนเสิร์ต|คอร์ส|เรียน/i, "fun"]
  ];

  // ป้ายกำกับแบบยืดหยุ่น (OCR มักอ่านสระ/วรรณยุกต์เพี้ยน)
  const RE_AMOUNT_LABEL = /จ\s*[ำํ้่]?\s*า?\s*น\s*ว\s*น|ยอด\s*(เงิน|โอน|ชำระ|ชําระ|รวม)?|amount|total|รวม(ทั้งสิ้น)?/i;
  const RE_FEE = /ค\s*่?\s*า\s*ธ\s*ร\s*ร\s*ม\s*เ?\s*น|ธรรมเน|fee|charge/i;
  const RE_BALANCE = /คงเหลือ|balance|วงเงิน/i;
  const RE_REF_LABEL = /เลขที่\s*รายการ|รหัส\s*อ้างอิง|เลขที่\s*อ้างอิง|หมายเลข\s*อ้างอิง|รหัส\s*รายการ|เลข\s*อ้างอิง|transaction\s*(id|no\.?)|ref(erence)?\s*\.?\s*(no\.?|id|code)?|อ้างอิง/i;
  const RE_MEMO_LABEL = /บันทึก\s*ช่วย\s*จ[ำํ]า?|บันทึก|หมายเหตุ|memo|note|ข้อความ/i;

  const pad = n => String(n).padStart(2, "0");

  function normalize(text) {
    let t = String(text || "");
    // "ต" มักถูกอ่านเป็นเลขไทย "๓" ในตัวย่อเดือน: "21 ๓.ค. 2569" → "21 ต.ค. 2569" (ทำก่อนแปลงเลขไทย)
    t = t.replace(/(\d\s*)[ต๓]{0,2}๓[ต๓]{0,2}(\s?\.?\s?ค)/g, "$1ต$2");
    t = t.replace(/[๐-๙]/g, d => String(TH_DIGITS.indexOf(d)));
    t = t.replace(/ํา/g, "ำ");                 // นิคหิต+า → ำ
    t = t.replace(/[“”„]/g, '"').replace(/[‘’`´]/g, "'");
    t = t.replace(/[ \t ]+/g, " ");
    // ตัวเลข: ตัดช่องว่างแทรก "1 ,250.00" "1, 250 . 00"
    t = t.replace(/(\d{1,2})\s?:\s?[.,]\s?(\d{2})(?!\d)/g, "$1:$2");          // "14:.05" → "14:05"
    t = t.replace(/(\d)\s*([,.])\s*(?=\d)/g, "$1$2");
    // ตัวอักษรที่ OCR สับสนกับตัวเลข เมื่ออยู่ระหว่างตัวเลข
    t = t.replace(/(\d)[Oo](?=\d)/g, "$10").replace(/(\d)[lI|](?=\d)/g, "$11");
    // สระ/วรรณยุกต์ลอยติดจุดในตัวย่อเดือน เช่น "ต.ุค." → "ต.ค."
    t = t.replace(/\.[ัิ-ฺ็-๎]+/g, ".");
    return t;
  }
  const lines = t => t.split(/\r?\n/).map(s => s.trim()).filter(Boolean);

  /** แปลงข้อความตัวเลขเงินให้เป็นตัวเลข รองรับ 1,250.00 / 1.250.00 / 1,250,00 / 1250 */
  function money(raw) {
    let s = String(raw).replace(/\s/g, "");
    if (!/\d/.test(s)) return null;
    const seps = [...s.matchAll(/[.,]/g)].map(m => m.index);
    if (seps.length) {
      const last = seps[seps.length - 1], tail = s.length - last - 1;
      if (tail === 2) s = s.slice(0, last).replace(/[.,]/g, "") + "." + s.slice(last + 1);       // ทศนิยม 2 ตำแหน่ง
      else if (tail === 3) s = s.replace(/[.,]/g, "");                                              // คั่นหลักพัน
      else if (tail === 1 && seps.length === 1) s = s.replace(",", ".");
      else s = s.replace(/[.,]/g, "");
    }
    const n = parseFloat(s);
    return isFinite(n) ? Math.round(n * 100) / 100 : null;
  }
  // ตัวเลขที่หน้าตาเหมือนยอดเงิน: มีทศนิยม 2 ตำแหน่ง หรือคั่นหลักพัน
  const RE_MONEY_TOKEN = /\d{1,3}(?:[,.]\d{3})+(?:[.,]\d{2})?(?!\d)|\d+[.,]\d{2}(?!\d)/g;
  const RE_ANY_NUM = /\d[\d,.]*/g;
  const looksDateTime = s => /\d{1,2}[:/]\d{2}/.test(s);

  function pickAmount(ls) {
    let afterFee = false;
    // 1) มีป้ายกำกับ "จำนวน/ยอด/amount" — ค่าอยู่บรรทัดเดียวกันหรือ 2 บรรทัดถัดไป
    for (let i = 0; i < ls.length; i++) {
      const l = ls[i];
      if (RE_FEE.test(l) || RE_BALANCE.test(l)) continue;
      if (!RE_AMOUNT_LABEL.test(l)) continue;
      for (let j = i; j <= Math.min(i + 2, ls.length - 1); j++) {
        const cand = j === i ? l.slice(l.search(RE_AMOUNT_LABEL)) : ls[j];
        if (j > i && (RE_FEE.test(cand) || RE_BALANCE.test(cand))) break;
        if (looksDateTime(cand)) continue;
        const m = cand.match(RE_MONEY_TOKEN) || cand.match(/\d+(?=\s*(บาท|thb|฿))/i);
        if (m) { const v = money(m[0]); if (v > 0) return { v, src: "label" }; }
      }
    }
    // 2) มีสัญลักษณ์เงิน: ฿1,250 / B1,250 / 1,250.00 บาท / 2,000.00 THB
    for (const l of ls) {
      if (RE_FEE.test(l) || RE_BALANCE.test(l)) { afterFee = !/\d/.test(l); continue; }   // ป้ายอยู่บรรทัดเดียว → ค่าอยู่บรรทัดถัดไป
      if (afterFee) { afterFee = false; continue; }                       // บรรทัดถัดจากป้ายค่าธรรมเนียม
      const m = l.match(/(?:฿|\bB|THB)\s?(\d[\d,.]*\d|\d)/i) || l.match(/(\d[\d,.]*\d|\d)\s*(?:บาท|บ\.|thb|฿)/i);
      if (m) { const v = money(m[1]); if (v > 0) return { v, src: "currency" }; }
    }
    // 3) ไม่มีอะไรช่วย: เลือกตัวเลขรูปแบบเงินที่มากที่สุด (ไม่นับบรรทัดค่าธรรมเนียม/วันเวลา/เลขอ้างอิง)
    let best = null; afterFee = false;
    for (const l of ls) {
      if (RE_FEE.test(l) || RE_BALANCE.test(l)) { afterFee = !/\d/.test(l); continue; }   // ป้ายอยู่บรรทัดเดียว → ค่าอยู่บรรทัดถัดไป
      if (afterFee) { afterFee = false; continue; }
      if (RE_REF_LABEL.test(l) || looksDateTime(l)) continue;
      for (const m of l.matchAll(RE_MONEY_TOKEN)) {
        const before = l.slice(0, m.index), after = l.slice(m.index + m[0].length);
        if (/[A-Za-z0-9]$/.test(before) || /^[A-Za-z0-9]/.test(after)) continue;  // เป็นส่วนของรหัส
        const v = money(m[0]); if (v > 0 && v < 1e8 && (best === null || v > best)) best = v;
      }
    }
    return best === null ? null : { v: best, src: "max" };
  }

  /** ตัวเลขรูปแบบเงินทั้งหมดในข้อความ พร้อมบริบท (อยู่บรรทัดค่าธรรมเนียม/ยอดคงเหลือ, มีสัญลักษณ์เงิน) */
  function moneyTokens(raw) {
    const ls = lines(normalize(raw)), out = [];
    let afterFee = false, afterBal = false;
    for (const l of ls) {
      const feeL = RE_FEE.test(l), balL = RE_BALANCE.test(l);
      const fee = feeL || afterFee, bal = balL || afterBal;
      afterFee = feeL && !/\d/.test(l); afterBal = balL && !/\d/.test(l);
      const push = (str, cur) => {
        const v = money(str); if (!(v > 0) || v >= 1e8) return;
        // "฿" มักถูกอ่านเป็น "8" ติดหน้าตัวเลข: 81,250 อาจเป็น ฿1,250
        const alt = /^8\d{1,3}(?:,\d{3})+(?:\.\d{2})?$/.test(str) ? money(str.slice(1)) : null;
        out.push({ v, fee, bal, cur, alt });
      };
      for (const m of l.matchAll(RE_MONEY_TOKEN)) {
        const before = l.slice(0, m.index), after = l.slice(m.index + m[0].length);
        if (/[A-Za-z0-9]$/.test(before.replace(/(฿|\bB|THB)\s?$/i, "")) || /^[A-Za-z0-9]/.test(after)) continue;   // ส่วนของรหัส
        if (/\d[.,\/:\-]$/.test(before) || /^[.,\/:\-]\d/.test(after)) continue;                               // ส่วนของวันที่/เวลา
        push(m[0], /(฿|\bB|THB)\s?$/i.test(before) || /^\s*(บาท|บ\.|thb|฿)/i.test(after));
      }
      for (const m of l.matchAll(/(?:฿|\bB|THB)\s?(\d{1,7})(?![\d,.])|(?:^|[^\d,.:\/])(\d{1,7})\s*(?:บาท|thb|฿)/ig)) push(m[1] || m[2], true);
    }
    return out;
  }

  function resolveYear(y, now) {
    const cur = now.getFullYear();
    if (y >= 2400) return y - 543;
    if (y >= 1900) return y;
    const be = 2500 + y - 543, ce = 2000 + y;     // ปี 2 หลัก: เลือก พ.ศ./ค.ศ. ที่ใกล้ปีปัจจุบัน
    return Math.abs(be - cur) <= Math.abs(ce - cur) ? be : ce;
  }
  const validDate = (y, m, d) => m >= 1 && m <= 12 && d >= 1 && d <= 31 && y > 2000 && y < 2100;

  function pickDate(t, now) {
    const monAlt = MONTHS.map(m => m.map(x => x.replace(/\./g, "\\s?\\.?\\s?")).join("|")).join("|");
    const re = new RegExp("(\\d{1,2})\\s*(" + monAlt + ")[a-z\\.]*\\s*\\.?\\s*(\\d{4}|\\d{2})(?!\\d)", "ig");
    for (const m of t.matchAll(re)) {
      const tok = m[2].toLowerCase().replace(/[\s.]/g, "");
      const mi = MONTHS.findIndex(row => row.some(x => { const k = x.toLowerCase().replace(/\./g, ""); return tok === k || tok.startsWith(k); }));
      const d = +m[1], y = resolveYear(+m[3], now);
      if (mi >= 0 && validDate(y, mi + 1, d)) return `${y}-${pad(mi + 1)}-${pad(d)}`;
    }
    for (const n of t.matchAll(/(^|\D)(\d{1,2})\s?[\/\-.]\s?(\d{1,2})\s?[\/\-.]\s?(\d{4}|\d{2})(?!\d)/g)) {
      const d = +n[2], mo = +n[3], y = resolveYear(+n[4], now);
      if (validDate(y, mo, d)) return `${y}-${pad(mo)}-${pad(d)}`;
    }
    return null;
  }

  /** วัน ปี และเวลาอ่านได้ แต่ตัวย่อเดือนอ่านไม่ออก (เช่น "20 aA. 69 16:22") → เลือกเดือนล่าสุดที่ไม่เกินวันนี้ */
  function pickDateLoose(t, now) {
    const m = t.match(/(^|[^\d.,:])(\d{1,2})\s+([^\s\d][^\d\n]{0,9}?)\s*(\d{4}|\d{2})\s*[-–·.,]?\s*(?:เวลา\s*)?([01]?\d|2[0-3])\s?[:.]\s?[0-5]\d/);
    if (!m) return null;
    const d = +m[2], y = resolveYear(+m[4], now);
    if (d < 1 || d > 31 || Math.abs(y - now.getFullYear()) > 1) return null;
    const today = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
    for (let k = 0; k < 12; k++) {
      const dt = new Date(now.getFullYear(), now.getMonth() - k, 1);
      if (dt.getFullYear() !== y) continue;
      const last = new Date(dt.getFullYear(), dt.getMonth() + 1, 0).getDate();
      const s = `${y}-${pad(dt.getMonth() + 1)}-${pad(d)}`;
      if (d <= last && s <= today) return s;
    }
    return null;
  }

  /** วันที่/เวลาที่ฝังอยู่ในเลขที่รายการ: yyyymmddHHMM… (เช่น ไทยพาณิชย์) หรือ 0NN+วันที่ของปี+HHMMSS (กสิกรไทย) */
  function dateFromRef(ref, now) {
    const r = String(ref || "");
    const today = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
    let m = r.match(/^(20\d{2})(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])(?:([01]\d|2[0-3])([0-5]\d))?/);
    if (m) {
      const date = `${m[1]}-${m[2]}-${m[3]}`;
      if (date <= today && +m[1] >= now.getFullYear() - 2) return { date, time: m[4] ? `${m[4]}:${m[5]}` : null };
    }
    m = r.match(/^0\d{2}([0-3]\d{2})([01]\d|2[0-3])([0-5]\d)[0-5]\d/);
    if (m && +m[1] >= 1 && +m[1] <= 366) {
      let y = now.getFullYear(), dt = new Date(y, 0, +m[1]);
      if (dt > now) dt = new Date(--y, 0, +m[1]);
      return { date: `${dt.getFullYear()}-${pad(dt.getMonth() + 1)}-${pad(dt.getDate())}`, time: `${m[2]}:${m[3]}`, needsTime: true };
    }
    return null;
  }
  /** ใช้วันที่จากเลขที่รายการเมื่อเวลาตรงกับที่อ่านได้จากสลิป (หลักฐาน 2 ทางตรงกัน) หรือเมื่ออ่านวันที่ไม่ได้เลย */
  function applyRefDate(r, now) {
    const e = dateFromRef(r.ref, now);
    if (!e) return r;
    const sameTime = e.time && r.time && e.time === r.time;
    if (e.needsTime && !sameTime && r.time) return r;              // รูปแบบนี้ต้องมีเวลายืนยัน
    if (sameTime || !r.date || r.dateGuess) {
      if (r.date !== e.date) { r.dateFixed = r.date || null; r.date = e.date; }
      r.dateGuess = false; r.dateFromRef = true;
      if (!r.time && e.time) r.time = e.time;
    }
    return r;
  }

  function pickTime(t) {
    const m = t.match(/(^|[^\d.,:])([01]?\d|2[0-3])\s?:\s?([0-5]\d)(?::[0-5]\d)?(?![\d,]|\.\d)/)
      || t.match(/(^|[^\d.,:])([01]?\d|2[0-3])\.([0-5]\d)(?=\s*(น\.|น\s|น$|นาฬิกา))/m);     // "0.00 บาท" ไม่ใช่เวลา
    return m ? `${pad(+m[2])}:${m[3]}` : null;
  }

  function pickAfterLabel(ls, re, validate) {
    for (let i = 0; i < ls.length; i++) {
      const m = ls[i].match(re);
      if (!m) continue;
      let rest = ls[i].slice(m.index + m[0].length).replace(/^[\s:：\-.|]+/, "").trim();
      if (!rest && ls[i + 1]) rest = ls[i + 1].trim();
      if (rest && (!validate || validate(rest))) return rest;
    }
    return null;
  }

  function pickRef(ls) {
    const lab = pickAfterLabel(ls, RE_REF_LABEL, s => /[A-Za-z0-9]{6,}/.test(s.replace(/\s/g, "")));
    if (lab) { const m = lab.replace(/\s/g, "").match(/[A-Za-z0-9]{6,}/); if (m) return m[0]; }
    // ไม่มีป้ายกำกับ: เลือกโทเคนยาวที่เป็นตัวเลขส่วนใหญ่ และไม่ใช่เลขบัญชีที่ถูกปิด (xxx) หรือยอดเงิน
    let best = null;
    for (const l of ls) {
      if (/x{2,}|X{2,}|\*{2,}/.test(l)) continue;
      for (const m of l.matchAll(/[A-Za-z0-9]{10,}/g)) {
        const tok = m[0], digits = (tok.match(/\d/g) || []).length;
        if (digits < 8 || digits / tok.length < 0.6) continue;
        if (/^0\d{9}$/.test(tok) && /โทร|tel|phone/i.test(l)) continue;
        if (!best || tok.length > best.length) best = tok;
      }
    }
    return best;
  }

  function pickMemo(ls) {
    const r = pickAfterLabel(ls, RE_MEMO_LABEL, s => !/^\d[\d,.]*\s*(บาท)?$/.test(s));
    return r ? r.replace(/\s{2,}/g, " ").replace(/[|_]+$/, "").trim().slice(0, 80) : "";
  }

  // ผู้โอน/ผู้รับ และเลขบัญชีท้าย 4 หลัก — อ่านตามป้ายกำกับ (จาก / ไปยัง / ผู้รับเงิน)
  // เพราะแต่ละธนาคารวางลำดับต่างกัน (บางธนาคารแสดงผู้รับก่อนผู้โอน)
  const RE_FROM_LABEL = /^(จาก|from|ผู้\s*โอน(\s*เงิน)?|บัญชี\s*ต้นทาง)(?=\s|:|：|$)\s*[:：]?\s*/i;
  const RE_TO_LABEL = /^(ไปยัง|ไปที่|ถึง|to|ผู้\s*รับ(\s*(เงิน|โอน))?|บัญชี\s*(ผู้\s*รับ|ปลายทาง)|ชำระ\s*ให้|ชําระ\s*ให้|ร้านค้า|biller|merchant)(?=\s|:|：|$)\s*[:：]?\s*/i;
  const RE_PERSON = /((?:นาย|นางสาว|น\.ส\.|นาง|ด\.ช\.|ด\.ญ\.|บจก\.?|บมจ\.?|บริษัท|หจก\.?|ร้าน|mr\.?|mrs\.?|ms\.?|miss)\s*[^\d\n]{2,40})/i;
  const RE_NOT_NAME = /สำเร็จ|สําเร็จ|ค่าธรรมเนียม|จำนวน|เลขที่|รหัส|อ้างอิง|วันที่|บันทึก|หมายเหตุ|^ธ\.|ธนาคาร|bank|พร้อมเพย์|promptpay/i;
  function maskedAcct(l) {
    const c = l.replace(/\s/g, "");
    const m = c.match(/[xX*•][xX*•\d\-]{4,}\d{3,4}[xX*•\-\d]*|\d{2,3}[xX*•][xX*•\-]{2,}\d{3,4}/);
    if (m) { const d = m[0].match(/\d{3,4}(?=[^\d]*$)/); return d ? d[0].slice(-4) : ""; }
    // ตัวปิดเลข (x) มักถูกอ่านเพี้ยน เช่น ">%%%-%-%5678-%": ดูจากรูปแบบ ขีด…ขีด เลข 4 หลัก ขีด ท้ายบรรทัด
    if (c.length <= 22 && (c.match(/-/g) || []).length >= 2) { const d = c.match(/(\d{4})-.{0,2}$/); if (d && !/\d{6,}/.test(c)) return d[1]; }
    return "";
  }
  const cleanName = s => (s || "").replace(/\s*(x{2,}|X{2,}|\*{2,}).*$/, "").replace(/[|_]+/g, " ").replace(/^[\s:：|.\-]+/, "").trim().slice(0, 60);

  function pickParties(ls) {
    const names = {}, accts = {}, seqN = [], seqA = [];
    let role = null, fresh = false, labeled = false, sinceAcct = -1, looseTo = "";
    for (let raw of ls) {
      let l = raw, m;
      if ((m = l.match(RE_TO_LABEL))) { role = "to"; fresh = true; labeled = true; l = l.slice(m[0].length); }
      else if ((m = l.match(RE_FROM_LABEL))) { role = "from"; fresh = true; labeled = true; l = l.slice(m[0].length); }
      l = l.trim();
      if (!l) continue;
      const a = maskedAcct(l);
      if (a) { seqA.push(a); if (role && !accts[role]) accts[role] = a; fresh = false; if (seqN.length === 1) sinceAcct = 0; continue; }
      if (RE_NOT_NAME.test(l) || /\d{3,}/.test(l)) { fresh = false; continue; }
      const p = l.match(RE_PERSON);
      // สลิปแบบไม่มีป้าย (เช่น K+): บรรทัดข้อความแรกหลังเลขบัญชีผู้โอน คือชื่อผู้รับ แม้ไม่มีคำนำหน้า (เช่น "ไลน์ เพย์")
      if (!p && !looseTo && sinceAcct >= 0 && sinceAcct < 2 && /[\u0E00-\u0E7F]{3,}|[A-Za-z]{4,}/.test(l.replace(/\s/g, "")) && l.length <= 40) looseTo = cleanName(l);
      if (sinceAcct >= 0) sinceAcct++;
      const nm = cleanName(p ? p[1] : (fresh && l.length >= 3 ? l : ""));
      if (nm.length >= 3) { if (!seqN.includes(nm)) seqN.push(nm); if (role && !names[role]) names[role] = nm; }
      fresh = false;
    }
    // ไม่มีป้ายกำกับ: ใช้ลำดับ ผู้โอนก่อน ผู้รับทีหลัง (แบบสลิปส่วนใหญ่)
    if (!names.from && !labeled) names.from = seqN[0] || "";
    if (!names.to) names.to = seqN.find(n => n !== names.from) || (!labeled ? looseTo : "") || "";
    if (!names.from) names.from = seqN.find(n => n !== names.to) || "";
    // สลิปจ่ายร้านค้าที่แสดงชื่อเดียว และเป็นชื่อบริษัท/ร้าน → เป็นผู้รับ ไม่ใช่ผู้โอน
    if (!labeled && names.from && !names.to && /^(บจก|บมจ|หจก|บริษัท|ร้าน)/.test(names.from)) { names.to = names.from; names.from = ""; }
    if (!labeled && seqA.length >= 2) { accts.from = accts.from || seqA[0]; accts.to = accts.to || seqA[1]; }
    else if (!accts.to && seqA.length >= 2) accts.to = seqA.find(a => a !== accts.from) || "";
    return { from: names.from || "", to: names.to || "", fromAcct: accts.from || "", toAcct: accts.to || "" };
  }

  // สลิปจากแอปธนาคารเกือบทั้งหมดเป็นสลิปของ "ผู้โอน" จึงถือเป็นรายจ่ายเสมอ
  // ยกเว้นมีข้อความยืนยันการรับเงินชัดเจน (ไม่นับป้าย "ผู้รับเงิน"/"ผู้รับโอน" ที่อยู่ในสลิปขาออก)
  function detectIncome(t) {
    const s = t.replace(/ผู้\s*รับ\s*(เงิน|โอน)?/g, " ").replace(/บัญชี\s*ผู้\s*รับ/g, " ");
    const inSig = /ได้\s*รับ\s*เงิน|รับ\s*เงิน\s*สำเร็จ|เงิน\s*เข้า\s*บัญชี|มี\s*เงิน\s*เข้า|you(?:'ve| have)?\s*received|money\s*received|incoming\s*transfer/i.test(s);
    const outSig = /โอน\s*เงิน|จ่าย|ชำระ|สแกน|ถอน|เติม\s*เงิน|payment|paid|transfer\s*success|bill/i.test(t);
    return inSig && !outSig;
  }
  function guessCategory(...texts) {
    const s = texts.filter(Boolean).join(" ");
    for (const [re, k] of CATEGORY_HINTS) if (re.test(s)) return k;
    return "transfer";
  }

  /** แยกข้อมูลจากข้อความ OCR ของสลิป — ฟังก์ชันล้วน ทดสอบได้ */
  function parseSlipText(raw, now) {
    now = now || new Date();
    const t = normalize(raw), ls = lines(t);
    const amt = pickAmount(ls), amount = amt ? amt.v : null;
    const bank = (BANKS.find(([re]) => re.test(t)) || [, ""])[1];
    const names = pickParties(ls);
    const memo = pickMemo(ls);
    const time = pickTime(t), ref = pickRef(ls);
    let date = pickDate(t, now), dateGuess = false;
    if (!date) { date = pickDateLoose(t, now); dateGuess = !!date; }
    const isIncome = detectIncome(t);
    // ประเภทรายการจากหัวสลิป ใช้ช่วยจัดหมวดเมื่ออ่านชื่อผู้รับไม่ออก
    const kind = /เติม\s*เงิน|top\s*-?\s*up/i.test(t) ? "topup" : /จ่าย\s*บิล|ชำระ\s*บิล|bill\s*payment/i.test(t) ? "bill" : /ถอน\s*เงิน|withdraw/i.test(t) ? "withdraw" : "transfer";
    const looksLikeSlip = amount !== null && (/สำเร็จ|สําเร็จ|successful|โอน|transfer|ชำระ|ชําระ|payment|พร้อมเพย์|promptpay/i.test(t) || !!bank);
    return applyRefDate({
      is_slip: looksLikeSlip, amount, amountSource: amt ? amt.src : null, tokens: moneyTokens(raw),
      date, dateGuess, time, bank, kind,
      from: names.from, to: names.to, fromAcct: names.fromAcct, toAcct: names.toAcct, ref, memo,
      direction: isIncome ? "income" : "expense",
      category: isIncome ? "transfer_in" : guessCategory(memo, names.to),
      title: (memo || names.to || "").slice(0, 30),
      confidence: score({ amount, date, time, ref })
    }, now);
  }
  function score(r) {
    let s = 0; if (r.amount) s += 2; if (r.date) s++; if (r.time) s++; if (r.ref) s++;
    return s >= 5 ? "high" : s >= 3 ? "medium" : "low";
  }

  // ---------- ตัดสินยอดเงินจากหลายรอบ ----------
  const key2 = v => Number(v).toFixed(2);
  /**
   * passes: [{ amount:{v,src}|null, tokens:[{v,fee,bal,cur,alt}], text:boolean }]
   * คืน { v, sure, why } — sure = มีอย่างน้อย 2 รอบยืนยันค่าเดียวกัน
   */
  function decideAmount(passes) {
    const P = passes.map(p => ({ amount: p.amount ? { ...p.amount } : null, tokens: (p.tokens || []).map(t => ({ ...t })), text: !!p.text }));
    // "฿" ที่ถูกอ่านเป็น "8": ถ้ารอบอื่นเห็นค่าที่ไม่มี 8 นำหน้า ให้ถือเป็นค่าเดียวกัน
    const allVals = new Set(); P.forEach(p => { p.tokens.forEach(t => allVals.add(key2(t.v))); if (p.amount) allVals.add(key2(p.amount.v)); });
    P.forEach(p => p.tokens.forEach(t => { if (t.alt && allVals.has(key2(t.alt))) { if (p.amount && key2(p.amount.v) === key2(t.v)) p.amount.v = t.alt; t.v = t.alt; } }));
    // ค่าที่รอบข้อความบอกว่าเป็นค่าธรรมเนียม/ยอดคงเหลือ ไม่ใช่ยอดโอน
    const notAmount = new Set(); P.forEach(p => p.tokens.forEach(t => { if (t.fee || t.bal) notAmount.add(key2(t.v)); }));
    const seen = new Map();
    P.forEach(p => {
      const vs = new Set(p.tokens.filter(t => !t.fee && !t.bal).map(t => key2(t.v)));
      if (p.amount) vs.add(key2(p.amount.v));
      vs.forEach(k => seen.set(k, (seen.get(k) || 0) + 1));
    });
    const n = v => seen.get(key2(v)) || 0;
    // ค่าที่ชนะอาจเป็น "฿" ที่ทุกรอบอ่านเป็น 8 (เช่น 81,250 ↔ ฿1,250) → ส่งค่าทางเลือกกลับไปให้ตรวจจากรูป
    const altOf = v => { let a = null; P.forEach(p => p.tokens.forEach(t => { if (t.alt && key2(t.v) === key2(v)) a = t.alt; })); return a; };
    const done = o => { const a = o.v !== null ? altOf(o.v) : null; if (a) o.alt = a; return o; };
    const labeled = P.filter(p => p.amount && p.amount.src === "label").map(p => p.amount.v);
    const picks = P.filter(p => p.amount).map(p => p.amount.v);
    // ก) ยอดที่อยู่หลังป้าย "จำนวน" และมีรอบอื่นเห็นค่าเดียวกัน
    const confirmedLabel = labeled.filter(v => n(v) >= 2);
    if (confirmedLabel.length) {
      const best = confirmedLabel.sort((a, b) => n(b) - n(a))[0];
      return done({ v: best, sure: true, why: "label+confirm" });
    }
    // ข) ค่าที่เห็นตรงกันอย่างน้อย 2 รอบ: เลือกค่าที่มากที่สุด (ยอดโอนมากกว่าค่าธรรมเนียมเสมอ)
    const twice = [...seen.entries()].filter(([k, c]) => c >= 2 && !notAmount.has(k)).map(([k]) => +k);
    if (twice.length) {
      const top = Math.max(...twice);
      // มีป้ายกำกับชี้ค่าอื่น (ยังไม่ถูกยืนยัน) → ยังไม่แน่ใจ ให้อ่านเพิ่ม
      if (labeled.length && !labeled.some(v => key2(v) === key2(top))) return done({ v: top, sure: false, why: "conflict" });
      return done({ v: top, sure: true, why: "agree" });
    }
    // ค) ไม่มีค่าใดถูกยืนยัน
    const fallback = labeled[0] !== undefined ? labeled[0] : picks[0] !== undefined ? picks[0] : null;
    if (fallback !== null) return done({ v: fallback, sure: false, why: "single" });
    const any = []; P.forEach(p => p.tokens.forEach(t => { if (!t.fee && !t.bal) any.push(t.v); }));
    return { v: any.length ? Math.max(...any) : null, sure: false, why: "none" };
  }

  // ---------- QR ตรวจสอบสลิป (มาตรฐาน mini-QR ของธนาคารไทย) ----------
  const BANK_CODES = { "002": "กรุงเทพ", "004": "กสิกรไทย", "006": "กรุงไทย", "011": "ttb", "014": "ไทยพาณิชย์", "022": "CIMB", "024": "UOB",
    "025": "กรุงศรี", "030": "ออมสิน", "033": "อาคารสงเคราะห์", "034": "ธ.ก.ส.", "069": "KKP", "073": "LH Bank" };
  function parseTLV(str) {
    const out = {}; let i = 0;
    while (i + 4 <= str.length) {
      const tag = str.substr(i, 2), len = parseInt(str.substr(i + 2, 2), 10);
      if (!/^\d\d$/.test(tag) || isNaN(len) || i + 4 + len > str.length) return null;
      out[tag] = str.substr(i + 4, len); i += 4 + len;
    }
    return i === str.length ? out : null;
  }
  /** ข้อความใน QR ของสลิป → { ref, bank } หรือ null ถ้าไม่ใช่ QR สลิป */
  function parseSlipQR(payload) {
    const top = parseTLV(String(payload || "").trim());
    if (!top || !top["00"]) return null;
    const sub = parseTLV(top["00"]);
    if (!sub || !sub["02"] || !/^[A-Za-z0-9]{8,40}$/.test(sub["02"])) return null;
    return { ref: sub["02"], bank: BANK_CODES[sub["01"]] || "", bankCode: sub["01"] || "" };
  }
  function readQR(img) {
    if (!root.jsQR) return null;
    try {
      for (const maxSide of [1400, 900]) {                    // ลองสองขนาด: QR เล็กบนรูปใหญ่ / รูปที่ถูกบีบอัด
        const s = Math.min(1, maxSide / Math.max(img.width, img.height));
        const cv = document.createElement("canvas");
        cv.width = Math.round(img.width * s); cv.height = Math.round(img.height * s);
        const cx = cv.getContext("2d", { willReadFrequently: true });
        cx.fillStyle = "#fff"; cx.fillRect(0, 0, cv.width, cv.height); cx.drawImage(img, 0, 0, cv.width, cv.height);
        const d = cx.getImageData(0, 0, cv.width, cv.height);
        const hit = root.jsQR(d.data, cv.width, cv.height, { inversionAttempts: "dontInvert" });
        const qr = hit && parseSlipQR(hit.data);
        if (qr) return qr;
        if (s === 1) break;
      }
    } catch (e) { /* ไม่มี QR ก็อ่านต่อด้วย OCR */ }
    return null;
  }

  // ---------- เตรียมรูป ----------
  // close = ลบลายเส้นบางๆ ของพื้นหลัง (ลายตึก/ลายน้ำ) ที่ทำให้ตัวเลขถูกอ่านเพี้ยน โดยตัวเลขตัวหนายังอยู่
  const V = {
    text: { name: "text", width: 640,  psm: "11" },                  // ข้อความทั้งใบ
    num1: { name: "num1", width: 1000, psm: "11", close: 5 },        // ตัวเลขตัวใหญ่ บนรูปที่ลบลายแล้ว
    num2: { name: "num2", width: 700,  psm: "11" },                  // ตัวเลขตัวบาง บนรูปปกติ (การลบลายจะลบตัวบางไปด้วย)
    tie:  { name: "tie",  width: 1000, psm: "6",  close: 5 },        // ใช้เมื่อยอดเงินขัดกัน
    more: { name: "more", width: 900,  psm: "6" }                    // ใช้เมื่ออ่านวันที่/เวลาไม่ได้
  };

  if (root.SlipOCRConfig) for (const k in root.SlipOCRConfig) Object.assign(V[k] || (V[k] = {}), root.SlipOCRConfig[k]);   // ปรับค่าได้จากภายนอก (ใช้ตอนทดสอบ)

  async function loadImage(file) {
    const url = URL.createObjectURL(file);
    try {
      return await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = url; });
    } finally { setTimeout(() => URL.revokeObjectURL(url), 0); }
  }

  // max แล้ว min (closing) ทีละแกน: เส้นมืดที่บางกว่า k พิกเซลหายไป เส้นที่หนากว่ายังคงรูปเดิม
  function closeGray(g, w, h, k) {
    const r = k >> 1, tmp = new Uint8ClampedArray(g.length);
    const run = (src, dst, isMax, horiz) => {
      const outer = horiz ? h : w, inner = horiz ? w : h, step = horiz ? 1 : w, row = horiz ? w : 1;
      for (let o = 0; o < outer; o++) {
        const base = o * row;
        for (let i = 0; i < inner; i++) {
          const a = i - r < 0 ? 0 : i - r, b = i + r >= inner ? inner - 1 : i + r;
          let v = src[base + a * step];
          for (let q = a + 1; q <= b; q++) { const x = src[base + q * step]; if (isMax ? x > v : x < v) v = x; }
          dst[base + i * step] = v;
        }
      }
    };
    run(g, tmp, true, true); run(tmp, g, true, false);
    run(g, tmp, false, true); run(tmp, g, false, false);
  }

  function prepCanvas(img, v) {
    const s = Math.min(2.5, v.width / img.width);
    const cv = document.createElement("canvas");
    cv.width = Math.round(img.width * s); cv.height = Math.round(img.height * s);
    const cx = cv.getContext("2d", { willReadFrequently: true });
    cx.fillStyle = "#fff"; cx.fillRect(0, 0, cv.width, cv.height);
    cx.imageSmoothingQuality = "high";
    cx.drawImage(img, 0, 0, cv.width, cv.height);
    const d = cx.getImageData(0, 0, cv.width, cv.height), p = d.data, n = p.length / 4;
    const g = new Uint8ClampedArray(n);
    let sum = 0;
    for (let i = 0, j = 0; j < n; i += 4, j++) { const y = (0.299 * p[i] + 0.587 * p[i + 1] + 0.114 * p[i + 2]) | 0; g[j] = y; sum += y; }
    // พื้นมืด (โหมดกลางคืน) → กลับสีให้เป็นตัวอักษรเข้มบนพื้นสว่าง
    if (sum / n < 110) for (let j = 0; j < n; j++) g[j] = 255 - g[j];
    if (v.close) closeGray(g, cv.width, cv.height, v.close);
    // ยืดคอนทราสต์ตามรูปจริง (ตัดปลาย 1%) โดยไม่ทำเป็นขาวดำ เพื่อเก็บตัวอักษรสีเทาไว้
    const hist = new Uint32Array(256); for (let j = 0; j < n; j++) hist[g[j]]++;
    let lo = 0, hi = 255, acc = 0; const cut = n * 0.01;
    for (let k = 0; k < 256; k++) { acc += hist[k]; if (acc > cut) { lo = k; break; } }
    acc = 0;
    for (let k = 255; k >= 0; k--) { acc += hist[k]; if (acc > cut) { hi = k; break; } }
    if (hi - lo < 40) { lo = 0; hi = 255; }
    const r = 255 / (hi - lo);
    for (let i = 0, j = 0; j < n; i += 4, j++) { const y = (g[j] - lo) * r; p[i] = p[i + 1] = p[i + 2] = y < 0 ? 0 : y > 255 ? 255 : y; }
    cx.putImageData(d, 0, 0);
    return cv;
  }

  async function prep(file, name) { return prepCanvas(await loadImage(file), V[name] || V.text); }

  // ---------- ตัวอ่าน: 2 เธรด (ไทย+อังกฤษ สำหรับข้อความ, อังกฤษอย่างเดียวสำหรับตัวเลข ซึ่งเร็วกว่ามาก) ----------
  const workers = {};
  function getWorker(langs, onProgress) {
    if (!root.Tesseract) return Promise.reject(new Error("ocr_unavailable"));
    const k = langs.join("+");
    if (!workers[k]) {
      const slot = workers[k] = { cb: null, p: null };
      slot.p = root.Tesseract.createWorker(langs, 1, { logger: m => { if (slot.cb && m.status) slot.cb(m); } })
        .catch(e => { delete workers[k]; throw e; });
    }
    workers[k].cb = onProgress || null;
    return workers[k].p;
  }
  async function recognize(worker, img, v, keep) {
    await worker.setParameters({ tessedit_pageseg_mode: v.psm });
    const cv = prepCanvas(img, v);
    const { data } = await worker.recognize(cv);
    if (keep) { keep.canvas = cv; keep.words = data.words || []; }
    return data.text || "";
  }

  /**
   * "฿" กับ "8" ต่างกันที่ขีดตั้งของ ฿ ยื่นเลยความสูงตัวเลขทั้งด้านบนและล่าง
   * วัดความสูงของอักขระตัวแรกของคำ เทียบกับตัวเลขที่เหลือ → true = เป็น ฿, false = เป็นเลข 8, null = วัดไม่ได้
   */
  function firstGlyphIsBaht(canvas, bbox) {
    try {
      const x0 = Math.max(0, bbox.x0 - 2), y0 = Math.max(0, bbox.y0 - 3), w = Math.min(canvas.width, bbox.x1 + 2) - x0, h = Math.min(canvas.height, bbox.y1 + 3) - y0;
      if (w < 12 || h < 8) return null;
      const d = canvas.getContext("2d", { willReadFrequently: true }).getImageData(x0, y0, w, h).data;
      let mn = 255, mx = 0; for (let i = 0; i < d.length; i += 4) { if (d[i] < mn) mn = d[i]; if (d[i] > mx) mx = d[i]; }
      if (mx - mn < 60) return null;
      const th = mn + (mx - mn) * 0.55, glyphs = []; let cur = null;
      for (let x = 0; x < w; x++) {
        let top = -1, bot = -1;
        for (let y = 0; y < h; y++) if (d[(y * w + x) * 4] < th) { if (top < 0) top = y; bot = y; }
        if (top >= 0) { if (!cur) glyphs.push(cur = { top, bot, w: 0 }); cur.top = Math.min(cur.top, top); cur.bot = Math.max(cur.bot, bot); cur.w++; }
        else cur = null;
      }
      const tall = glyphs.filter(g => g.bot - g.top >= h * 0.45);        // ข้ามจุลภาค/จุด
      if (tall.length < 3) return null;
      const first = tall[0], rest = tall.slice(1).map(g => g.bot - g.top).sort((a, b) => a - b), med = rest[rest.length >> 1];
      return (first.bot - first.top) >= med * 1.12;
    } catch (e) { return null; }
  }

  /** อ่านสลิปจากไฟล์รูป → ข้อมูลที่แยกแล้ว */
  /** นับสัญญาณว่าข้อความนี้มาจากสลิปโอนเงิน/จ่ายเงิน (ใช้คัดรูปอื่นทิ้ง) */
  function slipSignals(raw, extraNames) {
    const t = normalize(raw || "");
    const tests = [
      /สำเร็จ|สําเร็จ|successful|completed/i,
      /โอน\s*เงิน|เงิน\s*โอน|transfer|จ่าย\s*บิล|ชำระ\s*เงิน|ชําระ\s*เงิน|payment|เติม\s*เงิน|top\s*-?\s*up|ถอน\s*เงิน|สแกน\s*จ่าย/i,
      /เลข\s*ที่\s*รายการ|รหัส\s*อ้าง\s*อิง|หมาย\s*เลข\s*อ้าง\s*อิง|เลข\s*ที่\s*อ้าง\s*อิง|reference|ref\.?\s*(no|id)|transaction\s*(id|no|ref)/i,
      /จำนวน\s*เงิน|จํานวน\s*เงิน|จำนวน\s*:|amount|ค่า\s*ธรรมเนียม|fee\b/i,
      /[x×*]{2,}[-\s]?[\dx×*-]*\d{3,4}|\d{3}-\d-[x×*\d]{4,}-\d|พร้อมเพย์|promptpay|prompt\s*pay/i,
      /\d[\d,]*\.\d{2}\s*(บาท|baht|thb)|(บาท|baht|thb|฿)\s*\d[\d,]*\.\d{2}|฿/i,
    ];
    let n = tests.filter(re => re.test(t)).length;
    if (BANKS.some(([re]) => re.test(t))) n++;
    if ((extraNames || []).some(nm => { const k = String(nm).trim().split(/\s+/)[0]; return k && k.length >= 3 && t.includes(k); })) n++;
    return n;
  }

  /**
   * อ่านสลิป 1 รูป
   * opts.slipOnly: ใช้กับการนำเข้าอัตโนมัติ — ถ้ารูปไม่มี QR ของสลิป จะอ่านข้อความรอบเดียวก่อน
   *   แล้วหยุดทันทีถ้าไม่ใช่สลิป (คืน { is_slip:false, screened:true }) ไม่อ่านยอดเงิน/วันที่ต่อ
   * opts.names: ชื่อบัญชีของผู้ใช้ ช่วยยืนยันว่าเป็นสลิป
   */
  async function readSlip(file, onProgress, now, opts) {
    opts = opts || {};
    now = now || new Date();
    const report = (stage, m) => onProgress && onProgress({ ...m, stage });
    const img = await loadImage(file);
    const qr = readQR(img);
    const textW = getWorker(["tha", "eng"], m => report("read", m));
    const numW = getWorker(["eng"]).catch(() => null);          // เธรดตัวเลข: ถ้าเปิดไม่ได้ (หน่วยความจำน้อย) ใช้เธรดหลักแทน

    const texts = [];
    const keepA = {};
    const textJob = (async () => recognize(await textW, img, V.text, keepA))();
    if (opts.slipOnly && !qr) {
      const first = await textJob;
      if (slipSignals(first, opts.names) < 2) return { is_slip: false, screened: true, amount: null, raw: "── ข้อความ ──\n" + String(first || "").trim(), passes: 1 };
    }
    const numJob = (async () => {
      const w = await numW; if (!w) return null;
      const a = await recognize(w, img, V.num1), b = await recognize(w, img, V.num2);
      return [a, b];
    })().catch(() => null);
    const [textA, numsPar] = await Promise.all([textJob, numJob]);
    let nums = numsPar;
    if (!nums) { const w = await textW; report("verify", { status: "recognizing text", progress: 0.5 }); nums = [await recognize(w, img, V.num1)]; }
    texts.push(["ข้อความ", textA], ...nums.map((t, i) => ["ตัวเลข " + (i + 1), t]));

    const A = parseSlipText(textA, now);
    const passes = [{ text: true, amount: A.amount !== null ? { v: A.amount, src: A.amountSource } : null, tokens: A.tokens }]
      .concat(nums.map(t => ({ text: false, amount: null, tokens: moneyTokens(t) })));
    let dec = decideAmount(passes), extra = 0;
    if (!dec.sure) {
      // ยอดเงินยังไม่ถูกยืนยัน → อ่านเพิ่ม 1 รอบ (ไทย+อังกฤษ บนรูปที่ลบลายแล้ว เพื่อให้เห็นป้ายกำกับด้วย)
      report("verify", { status: "recognizing text", progress: 0 });
      getWorker(["tha", "eng"], m => report("verify", m));
      const t = await recognize(await textW, img, V.tie); extra++;
      texts.push(["ตรวจยอดเงิน", t]);
      const C = parseSlipText(t, now);
      passes.push({ text: true, amount: C.amount !== null ? { v: C.amount, src: C.amountSource } : null, tokens: C.tokens });
      dec = decideAmount(passes);
    }

    const result = { ...A };
    delete result.tokens;
    result.amount = dec.v; result.amountSure = dec.sure; result.amountWhy = dec.why;
    if (dec.alt) {
      // ทุกรอบอ่านได้ 8X,XXX: ตรวจจากรูปว่าอักขระตัวแรกเป็น ฿ หรือเลข 8
      const want = String(Math.round(dec.v)), word = (keepA.words || []).find(w => String(w.text || "").replace(/[^\d]/g, "").startsWith(want) && w.bbox);
      const isBaht = word ? firstGlyphIsBaht(keepA.canvas, word.bbox) : null;
      if (isBaht === true) { result.amount = dec.alt; result.amountWhy += "+baht"; }
      else if (isBaht === null) { result.amountSure = false; result.amountAlt = dec.alt; }
    }
    if (qr) {
      result.ref = qr.ref; result.refFromQR = true;
      if (qr.bank && !result.bank) result.bank = qr.bank;
      result.dateGuess = A.dateGuess; applyRefDate(result, now);
    }
    if (!result.date || !result.time) {
      // วันที่/เวลายังไม่ครบ → อ่านข้อความอีกรอบด้วยขนาดใหญ่ขึ้น
      report("verify", { status: "recognizing text", progress: 0 });
      getWorker(["tha", "eng"], m => report("verify", m));
      const t = await recognize(await textW, img, V.more); extra++;
      texts.push(["อ่านวันที่ซ้ำ", t]);
      const D = parseSlipText(t, now);
      if (!result.date && D.date) { result.date = D.date; result.dateGuess = D.dateGuess; }
      if (!result.time && D.time) result.time = D.time;
      for (const k of ["memo", "to", "from", "toAcct", "fromAcct", "bank"]) if (!result[k] && D[k]) result[k] = D[k];
      if (!result.ref && D.ref) result.ref = D.ref;
      applyRefDate(result, now);
    }
    result.is_slip = result.amount !== null && (A.is_slip || !!qr || !!result.bank);
    result.signals = slipSignals(textA, opts.names) + (qr ? 2 : 0);
    result.category = result.direction === "income" ? "transfer_in" : guessCategory(result.memo, result.to);
    result.title = (result.memo || result.to || "").slice(0, 30);
    result.confidence = !result.amountSure ? "low" : score(result);
    result.raw = texts.map(([label, t]) => `── ${label} ──\n${t.trim()}`).join("\n\n");
    result.passes = 1 + extra;
    return result;
  }

  const api = { parseSlipText, readSlip, slipSignals, normalize, money, moneyTokens, decideAmount, parseSlipQR, dateFromRef, _prep: prep, _variants: V, _baht: firstGlyphIsBaht };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.SlipOCR = api;
})(typeof window !== "undefined" ? window : globalThis);
