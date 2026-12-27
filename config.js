// ตั้งค่าการเชื่อมต่อ Supabase (ค่า 2 ตัวนี้เปิดเผยได้ ความปลอดภัยอยู่ที่ Row Level Security ใน supabase/schema.sql)
// ห้ามใส่ service_role key ที่นี่เด็ดขาด
window.DEBTBOOK_CONFIG = {
  supabaseUrl: 'https://lgsihqmvzpnfuwmhyodo.supabase.co',
  supabaseAnonKey: 'sb_publishable_xxM8FujeIHkCib8yLWfvcw_ji9JG23C'   // publishable key (เปิดเผยได้)
};
