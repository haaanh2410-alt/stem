import pg from "pg";
import dotenv from "dotenv";
import crypto from "node:crypto";
import { hashPassword, isHashed } from "./auth.js";

dotenv.config();
const { Pool } = pg;

export const db = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: { rejectUnauthorized: false }
});

// Chạy nhiều câu lệnh trong một transaction (tự ROLLBACK nếu có lỗi).
export async function withTransaction(fn) {
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    try { await client.query("ROLLBACK"); } catch { /* bỏ qua */ }
    throw err;
  } finally {
    client.release();
  }
}

export async function initDatabase() {
  try {
    await db.query("SELECT NOW()");
    console.log("[Smart STEM Backend] Da ket noi thanh cong toi Supabase PostgreSQL!");

    // Bảng lượt mượn/trả thiết bị — nguồn dữ liệu duy nhất cho việc mượn/trả.
    await db.query(`
      CREATE TABLE IF NOT EXISTS device_loans (
        id SERIAL PRIMARY KEY,
        device_code TEXT NOT NULL,
        borrower TEXT NOT NULL,
        borrower_class TEXT,
        borrower_phone TEXT,
        quantity INTEGER NOT NULL CHECK (quantity > 0),
        borrow_time TEXT NOT NULL,
        expected_return_time TEXT,
        actual_return_time TEXT,
        status TEXT NOT NULL DEFAULT 'Đang mượn',
        return_status TEXT,
        notes TEXT,
        created_by INTEGER,
        created_at TIMESTAMPTZ DEFAULT NOW()
      )
    `);
    await db.query(
      "CREATE INDEX IF NOT EXISTS idx_device_loans_code_status ON device_loans (device_code, status)"
    );

    // Nhật ký đồng thuận chia sẻ email khi đăng nhập
    await db.query(`
      CREATE TABLE IF NOT EXISTS login_consents (
        id SERIAL PRIMARY KEY,
        user_id INTEGER,
        full_name TEXT NOT NULL,
        class_name TEXT,
        student_id TEXT,
        email TEXT NOT NULL,
        consent_text TEXT NOT NULL,
        consented_at TIMESTAMPTZ DEFAULT NOW()
      )
    `);
    // Email / mã học sinh của người đặt lịch (lấy từ phiên đăng nhập)
    await db.query("ALTER TABLE bookings ADD COLUMN IF NOT EXISTS email TEXT");
    await db.query("ALTER TABLE bookings ADD COLUMN IF NOT EXISTS student_id TEXT");

    // Kệ thiết bị (cảm biến trọng lực / loadcell) và nhật ký mượn + biến động
    await db.query(`
      CREATE TABLE IF NOT EXISTS shelves (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        location TEXT,
        locker_ids TEXT NOT NULL,
        standard_weight_g DOUBLE PRECISION NOT NULL,
        min_ratio DOUBLE PRECISION NOT NULL DEFAULT 0.98,
        current_weight_g DOUBLE PRECISION NOT NULL,
        updated_at TEXT
      )
    `);
    await db.query(`
      CREATE TABLE IF NOT EXISTS shelf_logs (
        id SERIAL PRIMARY KEY,
        shelf_id TEXT NOT NULL,
        shelf_name TEXT,
        event_type TEXT NOT NULL,
        device_code TEXT,
        device_name TEXT,
        weight_g DOUBLE PRECISION,
        complete BOOLEAN,
        user_name TEXT,
        class_name TEXT,
        source TEXT,
        time TEXT,
        date TEXT,
        created_by INTEGER,
        created_at TIMESTAMPTZ DEFAULT NOW()
      )
    `);
    await db.query("CREATE INDEX IF NOT EXISTS idx_shelf_logs_id ON shelf_logs (id DESC)");
    // Hai kệ mặc định (khối lượng chuẩn 1 kg mỗi kệ — hiệu chuẩn lại nếu cần khi lắp loadcell thật)
    await db.query(
      `INSERT INTO shelves (id, name, location, locker_ids, standard_weight_g, min_ratio, current_weight_g, updated_at)
       VALUES ($1, $2, $3, $4, $5, 0.98, $5, '--:--'), ($6, $7, $8, $9, $10, 0.98, $10, '--:--')
       ON CONFLICT (id) DO NOTHING`,
      [
        "S01", "Kệ 01", "Khu thiết bị điện tử & đo lường", JSON.stringify(["L01", "L02", "L04", "L05"]), 1000,
        "S02", "Kệ 02", "Khu vật tư tiêu hao & Robot", JSON.stringify(["L06", "L07", "L08"]), 1000
      ]
    );
    // Chuyển kệ đã tạo bằng giá trị mẫu cũ (18 kg / 15 kg) sang 1 kg. Chỉ đụng tới giá trị mẫu cũ,
    // nên khối lượng chuẩn đã hiệu chuẩn thủ công sẽ không bị ghi đè.
    await db.query(
      "UPDATE shelves SET standard_weight_g = 1000, current_weight_g = 1000 WHERE id IN ('S01', 'S02') AND standard_weight_g IN (18000, 15000)"
    );

    await upgradePlaintextPasswords();
  } catch (err) {
    console.error("[Smart STEM Backend] Loi khoi tao co so du lieu:", err.message);
    throw err;
  }
}

// Mật khẩu cũ lưu dạng văn bản thường (do migrate.js chuyển sang) sẽ được băm tự động.
// Giá trị đăng nhập của người dùng KHÔNG đổi — chỉ cách lưu trong DB được bảo mật.
async function upgradePlaintextPasswords() {
  const { rows } = await db.query("SELECT id, password FROM users");
  let upgraded = 0;
  for (const u of rows) {
    if (isHashed(u.password)) continue;
    // Tài khoản không có mật khẩu → đặt mật khẩu ngẫu nhiên (cần đặt lại bằng set-password.js)
    const plain = u.password ? String(u.password) : crypto.randomBytes(24).toString("hex");
    await db.query("UPDATE users SET password = $1 WHERE id = $2", [await hashPassword(plain), u.id]);
    upgraded += 1;
  }
  if (upgraded > 0) {
    console.log(`[Smart STEM Backend] Da ma hoa mat khau cho ${upgraded} tai khoan cu.`);
  }
}