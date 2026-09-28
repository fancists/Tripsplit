-- ตัวชี้ตำแหน่ง sync เดิมใช้เวลา (updated_at ของเครื่องผู้ใช้ เทียบกับ now ของ server)
-- นาฬิกาสองฝั่งไม่ตรงกันแค่วินาทีเดียว รายการก็หลุดหายถาวร
-- เปลี่ยนมาใช้ rev = เลขรุ่นที่ server นับขึ้นเองทุกครั้งที่มีการเขียน ไม่พึ่งนาฬิกาใครเลย
ALTER TABLE trips ADD COLUMN rev INTEGER NOT NULL DEFAULT 0;
ALTER TABLE expenses ADD COLUMN rev INTEGER NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS idx_expenses_rev ON expenses (code, rev);
