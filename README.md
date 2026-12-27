# สมุดเจ้าหนี้ ลูกหนี้

เว็บแอพ (PWA) บันทึกสัญญากู้ยืม ตารางผ่อนชำระ ประวัติการโอน สลิป เงินต้นคงเหลือ และดอกเบี้ย
เป็นเว็บ static ล้วน ไม่มีขั้นตอน build ใช้ Supabase เป็นระบบสมาชิก ฐานข้อมูล และที่เก็บไฟล์

## ตั้งค่า Supabase

1. สร้างโปรเจกต์ที่ https://supabase.com
2. เปิด SQL Editor แล้วรันไฟล์ `supabase/schema.sql` ทั้งไฟล์
3. ไปที่ Project Settings > API คัดลอก **Project URL** และ **anon key** มาใส่ใน `config.js`
   (ห้ามใช้ service_role key)
4. ไปที่ Authentication > URL Configuration ตั้ง Site URL เป็นที่อยู่เว็บที่ deploy

## Deploy ด้วย GitHub Pages

Settings > Pages > Source: Deploy from a branch > `main` / root
เว็บจะอยู่ที่ `https://<user>.github.io/<repo>/`

## ใช้งานบนมือถือ

เปิดเว็บใน Safari หรือ Chrome แล้วเลือก Add to Home Screen

## โครงสร้าง

- `index.html` แอพทั้งหมด
- `config.js` ค่าเชื่อมต่อ Supabase
- `sw.js`, `manifest.webmanifest`, `icons/` ส่วนของ PWA
- `vendor/` ไลบรารี supabase-js 2.45.4
- `supabase/schema.sql` ตาราง สิทธิ์ (RLS) และ bucket เก็บไฟล์
