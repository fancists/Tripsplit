-- ทริป: เก็บทุกฟิลด์ยกเว้น expenses ไว้เป็น JSON ก้อนเดียว (ชื่อ สกุลเงิน สมาชิก ฯลฯ)
CREATE TABLE IF NOT EXISTS trips (
  code       TEXT PRIMARY KEY,
  meta       TEXT    NOT NULL,
  updated_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);

-- รายการค่าใช้จ่าย: แยกเป็นแถวต่อรายการ เพื่อให้สองคนกรอกพร้อมกันแล้วไม่ทับกันหาย
-- deleted = 1 คือ tombstone (ต้องเก็บไว้ ไม่ลบจริง ไม่งั้นเครื่องอื่นจะ sync กลับมาใหม่)
CREATE TABLE IF NOT EXISTS expenses (
  code       TEXT    NOT NULL,
  id         TEXT    NOT NULL,
  data       TEXT,
  deleted    INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (code, id)
);

CREATE INDEX IF NOT EXISTS idx_expenses_since ON expenses (code, updated_at);
