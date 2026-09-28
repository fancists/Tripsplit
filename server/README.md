# TripSplit sync — Cloudflare Worker + D1

ตัว backend ให้เพื่อนเปิดลิงก์แล้วเห็น/กรอกทริปเดียวกันได้ ไม่มีระบบ login — **ใครรู้ share code คนนั้นเข้าถึงทริปนั้นได้** (แนวเดียวกับลิงก์เชิญของ Google Docs)

เลือก Cloudflare เพราะ **ไม่มีกลไก pause เมื่อไม่มีคนใช้** ต่างจาก Supabase free ที่หลับเมื่อไม่มี activity 7 วัน — สำคัญเพราะ TripSplit ใช้เป็นช่วง ๆ ปีละไม่กี่ทริป

## ขั้นตอน deploy (ทำครั้งเดียว ~10 นาที)

1. สมัคร Cloudflare (ฟรี ไม่ต้องผูกบัตร) ที่ https://dash.cloudflare.com/sign-up
2. เข้าโฟลเดอร์นี้แล้ว login:
   ```bash
   cd "C:\Users\apinya.ch\Desktop\Tripsplit\server"
   npx wrangler login
   ```
   จะเปิดเบราว์เซอร์ให้กด Allow
3. สร้าง database:
   ```bash
   npx wrangler d1 create tripsplit
   ```
   จะได้ `database_id` มา → เอาไปแทน `PASTE_DATABASE_ID_HERE` ใน `wrangler.toml`
4. สร้างตารางบน database จริง:
   ```bash
   npm run migrate
   ```
5. deploy:
   ```bash
   npm run deploy
   ```
   จะได้ URL หน้าตาแบบ `https://tripsplit-sync.<ชื่อบัญชี>.workers.dev`
6. เอา URL นั้นไปใส่ในไฟล์ `../sync.js` บรรทัด `const SYNC_API` แล้ว deploy หน้าเว็บใหม่

เช็คว่าใช้ได้: เปิด `https://tripsplit-sync.<ชื่อบัญชี>.workers.dev/api/health` ต้องเห็น `{"ok":true,...}`

## รันทดสอบในเครื่อง (ไม่ต้อง login ไม่แตะของจริง)

```bash
npm run migrate:local
npm run dev
```

ได้ `http://127.0.0.1:8787` — `sync.js` จะเลือก URL นี้ให้เองเมื่อเปิดหน้าเว็บจาก localhost

## API

| เส้นทาง | ทำอะไร |
|---|---|
| `POST /api/trips` | สร้างทริป → `{ code }` (code 6 ตัว) |
| `GET /api/trips/:code?since=ms` | ดึงทริป (ใส่ `since` = เอาแต่ที่เปลี่ยนหลังจากนั้น) |
| `POST /api/trips/:code/sync` | ส่งขึ้น + รับลง ในรอบเดียว |
| `GET /api/health` | เช็คว่ายังตื่น |

## กติกาการรวมข้อมูล (สำคัญ)

- **รายการค่าใช้จ่ายแยกเป็นแถวต่อรายการ** ไม่ใช่ JSON ก้อนเดียว — สองคนกรอกพร้อมกันจึงไม่ทับกันหาย
- ชนกันที่รายการเดียวกัน → **`updated_at` ใหม่กว่าชนะ** (last-write-wins ต่อแถว) ใช้เวลาจากเครื่องผู้ใช้ ถ้านาฬิกาเครื่องใครเพี้ยนมาก การตัดสินจะเพี้ยนตาม
- **ลบแล้วเก็บ tombstone** (`deleted = 1`) ไม่ลบแถวจริง ไม่งั้นเครื่องอื่นจะ sync รายการที่ลบแล้วกลับมา
- ข้อมูลทริป (ชื่อ/สมาชิก/สกุลเงิน) เป็นก้อนเดียว → ใครแก้ทีหลังทับของก่อนหน้า

## โควตาที่ใช้ (free plan)

100,000 requests/วัน, D1 อ่าน 5 ล้าน row/วัน เขียน 100,000 row/วัน, เก็บได้ 5GB
ทริปหนึ่งหนักไม่ถึง 50KB และ client poll ทุก 8 วินาทีเฉพาะตอนเปิดแอปอยู่ — ใช้กันทั้งแก๊งก็ไม่แตะเพดาน

## ความปลอดภัย

- ไม่มี login: รู้ code = เข้าถึงได้ **อย่าโพสต์ลิงก์ทริปในที่สาธารณะ**
- code 6 ตัวจากตัวอักษร 31 ตัว ≈ 8.9 แสนล้านแบบ สุ่มเดาไม่ไหว แต่ก็ไม่ได้เข้ารหัสข้อมูล
- ถ้าต้องการเข้มกว่านี้ (เช่น ต้องกรอก PIN ก่อนเข้าทริป) บอกได้ เพิ่มได้ไม่ยาก
