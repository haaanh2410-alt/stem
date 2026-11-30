import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { db, initDatabase, withTransaction } from "./database.js";
import {
  signToken, verifyToken, verifyPassword, hashPassword, getJwtSecret,
  loginBlockedSeconds, recordLoginFailure, clearLoginFailures
} from "./auth.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// ------------------------------------------------------------------
// CẤU HÌNH
// ------------------------------------------------------------------
const PORT = process.env.PORT || 5000;
const JWT_SECRET = getJwtSecret(); // production mà thiếu JWT_SECRET thì dừng ngay
const JWT_TTL_SECONDS = 8 * 60 * 60; // phiên đăng nhập 8 giờ
const APP_TIMEZONE = process.env.APP_TIMEZONE || "Asia/Ho_Chi_Minh";
const TZ_OFFSET = process.env.APP_TZ_OFFSET || "+07:00"; // dùng khi giờ gửi lên không có múi giờ
const TRUST_PROXY = process.env.TRUST_PROXY === "true"; // bật khi chạy sau proxy (Render, Nginx...)
const DEVICE_API_KEY = process.env.DEVICE_API_KEY || ""; // khóa cho ESP32 / camera AI
const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGINS || "")
  .split(",").map((s) => s.trim()).filter(Boolean);

// Danh mục thiết bị gốc (để biết số lượng khi thiết bị chưa có trong bảng devices)
let CATALOG = [];
try {
  ({ INITIAL_EQUIPMENT_DATA: CATALOG } = await import("../src/equipmentData.js"));
} catch {
  console.warn("[Smart STEM Backend] Không đọc được src/equipmentData.js — chỉ dùng bảng devices để kiểm tra số lượng.");
}

// Ma trận phân quyền (khớp với navItems ở giao diện)
const ACCESS = {
  bookingCreate: ["admin", "manager", "teacher", "student", "guest"],
  bookingManage: ["admin", "manager"],
  lockerControl: ["admin", "manager", "teacher"],
  shelfControl: ["admin", "manager", "teacher"], // mô phỏng thay đổi trọng lượng
  shelfCalibrate: ["admin", "manager"], // đặt khối lượng chuẩn
  logsView: ["admin", "principal", "manager"], // nhật ký hộc tủ, ra/vào, camera
  deviceBorrow: ["admin", "manager", "teacher", "student"],
  deviceEdit: ["admin", "manager", "teacher"],
  deviceDelete: ["admin"],
  loansFull: ["admin", "manager", "teacher"], // được xem đầy đủ thông tin người mượn
  usersList: ["admin"]
};
const CSV_ACCESS = {
  bookings: ["admin", "principal", "manager"],
  devices: ["admin", "principal", "manager", "teacher"],
  "locker-logs": ACCESS.logsView,
  "entry-logs": ACCESS.logsView,
  "shelf-logs": ACCESS.logsView
};

// ------------------------------------------------------------------
// TIỆN ÍCH
// ------------------------------------------------------------------
class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function sendJson(res, statusCode, data) {
  res.writeHead(statusCode, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(data));
}

function applyCommonHeaders(req, res) {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "no-referrer");
  // CORS: mặc định chỉ cùng origin. Muốn cho phép origin khác, khai báo ALLOWED_ORIGINS.
  const origin = req.headers.origin;
  if (origin && ALLOWED_ORIGINS.includes(origin)) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization, X-Device-Key");
  }
}

function parseBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > 1024 * 1024) {
        req.destroy();
        reject(new HttpError(413, "Dữ liệu gửi lên quá lớn"));
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (size === 0) return resolve({});
      try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        resolve(parsed && typeof parsed === "object" ? parsed : {});
      } catch {
        reject(new HttpError(400, "Dữ liệu gửi lên không hợp lệ"));
      }
    });
    req.on("error", reject);
  });
}

function getClientIp(req) {
  if (TRUST_PROXY) {
    const xff = String(req.headers["x-forwarded-for"] || "").split(",")[0].trim();
    if (xff) return xff;
  }
  return req.socket.remoteAddress || "unknown";
}

function cleanStr(value, max, { required = false, label = "Dữ liệu" } = {}) {
  const s = value == null ? "" : String(value).trim();
  if (required && !s) throw new HttpError(400, `${label} là bắt buộc`);
  if (s.length > max) throw new HttpError(400, `${label} quá dài (tối đa ${max} ký tự)`);
  return s;
}

function isValidDate(s) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

// Giờ không kèm múi giờ (vd "2026-11-29T10:00" do ô nhập của trình duyệt) hiểu là giờ Việt Nam.
function parseTime(value) {
  if (!value) return NaN;
  let v = String(value).trim();
  if (!/(Z|[+-]\d{2}:?\d{2})$/i.test(v)) {
    if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(v)) v += ":00";
    v += TZ_OFFSET;
  }
  return Date.parse(v);
}

function parsePeriods(value) {
  try {
    const arr = JSON.parse(value || "[]");
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

function nowStrings() {
  const now = new Date();
  return {
    time: now.toLocaleTimeString("vi-VN", { hour: "2-digit", minute: "2-digit", second: "2-digit", timeZone: APP_TIMEZONE }),
    date: now.toLocaleDateString("vi-VN", { timeZone: APP_TIMEZONE })
  };
}

function csvCell(value) {
  let s = value == null ? "" : String(value);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`; // chống chèn công thức Excel
  return `"${s.replace(/"/g, '""')}"`;
}

// ------------------------------------------------------------------
// THÔNG TIN NGƯỜI DÙNG KHI ĐĂNG NHẬP (họ tên, lớp, mã học sinh, email + đồng thuận)
// ------------------------------------------------------------------
const CONSENT_TEXT = "Tôi đồng thuận việc chia sẻ email cho việc đăng kí lịch sử dụng stem";

function validateProfile(p) {
  if (!p || typeof p !== "object") {
    throw new HttpError(400, "Vui lòng nhập họ tên, lớp, email và đồng thuận chia sẻ email.");
  }
  const fullName = cleanStr(p.fullName, 100, { required: true, label: "Họ và tên" });
  if (fullName.length < 2) throw new HttpError(400, "Họ và tên quá ngắn");
  const className = cleanStr(p.className, 100, { required: true, label: "Lớp / Đơn vị" });
  const email = cleanStr(p.email, 254, { required: true, label: "Email" }).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new HttpError(400, "Email không hợp lệ");
  const studentId = cleanStr(p.studentId, 30, { label: "Mã học sinh" });
  if (studentId && !/^[A-Za-z0-9._-]+$/.test(studentId)) throw new HttpError(400, "Mã học sinh không hợp lệ");
  if (p.consent !== true) throw new HttpError(400, "Bạn cần đồng thuận chia sẻ email để tiếp tục");
  return { fullName, className, studentId, email };
}

// ------------------------------------------------------------------
// XÁC THỰC & PHÂN QUYỀN
// ------------------------------------------------------------------
function getUser(req) {
  const m = String(req.headers.authorization || "").match(/^Bearer\s+(.+)$/i);
  if (!m) return null;
  const p = verifyToken(m[1], JWT_SECRET);
  return p
    ? {
        id: Number(p.sub), username: p.username, role: p.role, name: p.name,
        profile: { fullName: p.fn || "", className: p.cn || "", studentId: p.sid || "", email: p.em || "" }
      }
    : null;
}

function requireAuth(req, roles) {
  const user = getUser(req);
  if (!user) throw new HttpError(401, "Vui lòng đăng nhập để tiếp tục");
  if (roles && !roles.includes(user.role)) {
    throw new HttpError(403, "Bạn không có quyền thực hiện thao tác này");
  }
  return user;
}

// Thiết bị phần cứng (ESP32, camera AI) gửi header X-Device-Key
function isDeviceRequest(req) {
  if (!DEVICE_API_KEY) return false;
  const given = Buffer.from(String(req.headers["x-device-key"] || ""));
  const expected = Buffer.from(DEVICE_API_KEY);
  return given.length === expected.length && crypto.timingSafeEqual(given, expected);
}

// ------------------------------------------------------------------
// MƯỢN / TRẢ THIẾT BỊ — logic dùng chung
// ------------------------------------------------------------------
async function lockDevice(client, code) {
  await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`device:${code}`]);
}

async function activeQty(client, code) {
  const { rows } = await client.query(
    "SELECT COALESCE(SUM(quantity), 0)::int AS taken FROM device_loans WHERE device_code = $1 AND status = 'Đang mượn'",
    [code]
  );
  return rows[0].taken;
}

// Thông tin thiết bị: ưu tiên bảng devices, nếu chưa có thì dùng danh mục gốc
async function getDeviceMeta(client, code) {
  const { rows } = await client.query(
    "SELECT code, name, type, parent_code, locker_id, quantity FROM devices WHERE code = $1 ORDER BY id LIMIT 1",
    [code]
  );
  if (rows[0]) {
    const r = rows[0];
    return { code: r.code, name: r.name, type: r.type || "standalone", parentCode: r.parent_code || null, locker_id: r.locker_id, quantity: Number(r.quantity) || 0 };
  }
  const item = CATALOG.find((d) => d.code === code);
  return item
    ? { code: item.code, name: item.name, type: item.type, parentCode: item.parentCode || null, locker_id: item.locker_id, quantity: Number(item.quantity) || 0 }
    : null;
}

async function getStock(client, code) {
  const meta = await getDeviceMeta(client, code);
  return meta ? { name: meta.name, quantity: meta.quantity, meta } : null;
}

// Đồng bộ lại các cột available/status/borrower của bảng devices (để xuất CSV đúng)
async function syncDeviceRow(client, code, quantity) {
  const { rows } = await client.query(
    "SELECT borrower, borrow_time FROM device_loans WHERE device_code = $1 AND status = 'Đang mượn' ORDER BY id DESC",
    [code]
  );
  const taken = await activeQty(client, code);
  const available = Math.max(0, quantity - taken);
  const latest = rows[0];
  await client.query(
    `UPDATE devices SET
       available = $2::int,
       status = CASE
         WHEN $3::boolean AND $2::int = 0 THEN 'Đang mượn'
         WHEN status IN ('Đang mượn', 'Đang sử dụng') THEN 'Sẵn sàng'
         ELSE status
       END,
       borrower = $4,
       borrow_date = $5
     WHERE code = $1`,
    [
      code,
      available,
      rows.length > 0,
      latest ? latest.borrower : null,
      latest ? new Date(latest.borrow_time).toLocaleDateString("vi-VN", { timeZone: APP_TIMEZONE }) : null
    ]
  );
}

// ------------------------------------------------------------------
// KỆ THIẾT BỊ (cảm biến trọng lực)
// ------------------------------------------------------------------
const round1 = (n) => Math.round(n * 10) / 10;

function parseIds(value) {
  try {
    const arr = JSON.parse(value || "[]");
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

// Kệ "đủ thiết bị" khi khối lượng hiện tại >= khối lượng chuẩn x tỉ lệ đạt (mặc định 98%)
function toShelf(r) {
  const standard = Number(r.standard_weight_g) || 0;
  const ratio = Number(r.min_ratio) || 0.98;
  const current = Number(r.current_weight_g) || 0;
  const threshold = round1(standard * ratio);
  return {
    id: r.id, name: r.name, location: r.location, lockerIds: parseIds(r.locker_ids),
    standardWeightG: standard, minRatio: ratio, thresholdG: threshold, currentWeightG: current,
    complete: current >= threshold, updatedAt: r.updated_at
  };
}

function toShelfLog(r, user) {
  const full = ACCESS.loansFull.includes(user.role) || r.created_by === user.id;
  return {
    id: r.id, shelfId: r.shelf_id, shelfName: r.shelf_name, eventType: r.event_type,
    deviceCode: r.device_code, deviceName: r.device_name,
    weightG: r.weight_g == null ? null : Number(r.weight_g), complete: r.complete,
    userName: full ? r.user_name || "" : r.user_name ? "•••" : "",
    className: full ? r.class_name || "" : "",
    source: r.source, time: r.time, date: r.date, mine: r.created_by === user.id
  };
}

async function logShelf(client, shelf, e, actorId) {
  const { time, date } = nowStrings();
  await client.query(
    `INSERT INTO shelf_logs
       (shelf_id, shelf_name, event_type, device_code, device_name, weight_g, complete, user_name, class_name, source, time, date, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
    [
      shelf.id, shelf.name, e.eventType, e.deviceCode || null, e.deviceName || null, shelf.currentWeightG, shelf.complete,
      e.userName || null, e.className || null, e.source || null, time, date, actorId ?? null
    ]
  );
}

// Các BỘ CHÍNH (type = 'main') đặt trên một kệ — thiết bị lẻ và linh kiện nhỏ không tính vào kệ
async function getShelfDevices(client, shelf) {
  const { rows } = await client.query(
    "SELECT code, quantity FROM devices WHERE locker_id = ANY($1::text[]) AND type = 'main'",
    [shelf.lockerIds]
  );
  if (rows.length > 0) return rows;
  return CATALOG.filter((d) => d.type === "main" && shelf.lockerIds.includes(d.locker_id));
}

// Khi có người mượn/trả một BỘ CHÍNH: loadcell sẽ đo lệch đi. Chưa có phần cứng thì mô phỏng bằng cách
// chia đều khối lượng chuẩn của kệ cho tổng số bộ trên kệ (cộng số lượng của mọi bộ chính); mượn q bộ thì
// giảm q/tổng khối lượng chuẩn. Khi ESP32 báo khối lượng thật, giá trị đo thật sẽ ghi đè lên.
async function adjustShelfForLoan(client, meta, qty, kind, who, source) {
  if (!meta || !meta.locker_id || meta.type !== "main") return null; // chỉ bộ chính mới tác động lên kệ
  const { rows } = await client.query("SELECT * FROM shelves ORDER BY id FOR UPDATE");
  const row = rows.find((r) => parseIds(r.locker_ids).includes(meta.locker_id));
  if (!row) return null; // thiết bị nằm ở kho, không thuộc kệ nào
  const before = toShelf(row);

  const devices = await getShelfDevices(client, before);
  const totalUnits = Math.max(1, devices.reduce((sum, d) => sum + (Number(d.quantity) || 0), 0));
  const delta = (before.standardWeightG * qty) / totalUnits;
  const raw = kind === "borrow" ? before.currentWeightG - delta : before.currentWeightG + delta;
  const next = Math.min(before.standardWeightG, Math.max(0, round1(raw)));

  const { rows: upd } = await client.query(
    "UPDATE shelves SET current_weight_g = $1, updated_at = $2 WHERE id = $3 RETURNING *",
    [next, nowStrings().time, before.id]
  );
  const shelf = toShelf(upd[0]);
  await logShelf(client, shelf, {
    eventType: kind, deviceCode: meta.code, deviceName: meta.name,
    userName: who.borrower, className: who.borrowerClass, source
  }, who.actorId);
  return { shelf };
}

// Tạo lượt mượn (dùng chung cho trang Thiết bị và quét QR trên kệ)
async function createLoan(client, user, input, source) {
  const { code, borrower, borrowerClass = "", borrowerPhone = "", quantity, expected = null, notes = "" } = input;
  await lockDevice(client, code); // hai người mượn cùng lúc sẽ được xử lý lần lượt
  const meta = await getDeviceMeta(client, code);
  if (!meta) throw new HttpError(404, "Không tìm thấy thiết bị");

  const available = meta.quantity - (await activeQty(client, code));
  if (available <= 0) throw new HttpError(409, "Thiết bị này hiện đã được mượn hết");
  if (quantity > available) throw new HttpError(409, `Chỉ còn ${available} thiết bị khả dụng`);

  const { rows } = await client.query(
    `INSERT INTO device_loans
       (device_code, borrower, borrower_class, borrower_phone, quantity, borrow_time, expected_return_time, notes, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING *`,
    [code, borrower, borrowerClass, borrowerPhone, quantity, new Date().toISOString(), expected, notes, user.id]
  );
  await syncDeviceRow(client, code, meta.quantity);
  const adj = await adjustShelfForLoan(client, meta, quantity, "borrow", { borrower, borrowerClass, actorId: user.id }, source);
  return { loan: rows[0], meta, shelf: adj ? adj.shelf : null };
}

// Mã trong QR có thể là mã thiết bị trần ("2.2"), JSON {"code":"2.2"}, hoặc đường dẫn có ?code=2.2
function extractDeviceCode(raw) {
  let text = String(raw).trim();
  try {
    const obj = JSON.parse(text);
    if (obj && typeof obj === "object" && obj.code) text = String(obj.code);
  } catch { /* không phải JSON */ }
  try {
    const u = new URL(text);
    text = u.searchParams.get("code") || u.searchParams.get("device") || decodeURIComponent(u.pathname.split("/").filter(Boolean).pop() || text);
  } catch { /* không phải URL */ }
  const m = text.match(/^(?:code|device)\s*[:=]\s*(.+)$/i);
  if (m) text = m[1];
  return text.trim().slice(0, 50);
}

// Chuyển dòng DB → đối tượng gửi cho giao diện. Người không đủ quyền chỉ thấy thông tin đã ẩn.
function toLoan(r, user) {
  const full = ACCESS.loansFull.includes(user.role) || r.created_by === user.id;
  return {
    id: r.id,
    deviceCode: r.device_code,
    borrower: full ? r.borrower : "•••",
    borrowerClass: full ? r.borrower_class || "" : "",
    borrowerPhone: full ? r.borrower_phone || "" : "",
    quantity: r.quantity,
    borrowTime: r.borrow_time,
    expectedReturnTime: r.expected_return_time,
    actualReturnTime: r.actual_return_time,
    status: r.status,
    returnStatus: r.return_status,
    notes: full ? r.notes || "" : "",
    mine: r.created_by === user.id
  };
}

function maskDevice(d, user) {
  if (ACCESS.loansFull.includes(user.role)) return d;
  return { ...d, borrower: d.borrower ? "•••" : null, borrow_date: null };
}

// ------------------------------------------------------------------
// XỬ LÝ API
// ------------------------------------------------------------------
async function handleApi(req, res, pathname, url, method) {
  // ---------------- AUTH ----------------
  if (pathname === "/api/auth/login" && method === "POST") {
    const { username, password, profile: rawProfile } = await parseBody(req);
    if (
      typeof username !== "string" || typeof password !== "string" ||
      !username || !password || username.length > 100 || password.length > 200
    ) {
      throw new HttpError(400, "Vui lòng nhập tên đăng nhập và mật khẩu");
    }

    const ip = getClientIp(req);
    const userKey = `u:${ip}|${username.toLowerCase()}`;
    const ipKey = `i:${ip}`;
    const limits = [[userKey, 5], [ipKey, 30]];

    const blocked = loginBlockedSeconds(limits);
    if (blocked > 0) {
      res.setHeader("Retry-After", String(blocked));
      throw new HttpError(429, `Đăng nhập sai quá nhiều lần. Vui lòng thử lại sau ${Math.ceil(blocked / 60)} phút.`);
    }

    const profile = validateProfile(rawProfile);

    const { rows } = await db.query(
      "SELECT id, username, password, name, role, department FROM users WHERE username = $1",
      [username]
    );
    const row = rows[0];
    // Tài khoản không tồn tại vẫn tốn thời gian băm như bình thường (tránh dò tên đăng nhập qua thời gian phản hồi)
    const ok = row ? await verifyPassword(password, row.password) : (await hashPassword(password), false);
    if (!ok) {
      recordLoginFailure(limits);
      throw new HttpError(401, "Sai tên đăng nhập hoặc mật khẩu");
    }

    clearLoginFailures(userKey);
    if (row.role === "student" && !profile.studentId) {
      throw new HttpError(400, "Học sinh cần nhập mã học sinh");
    }

    const user = { id: row.id, username: row.username, name: row.name, role: row.role, department: row.department };
    const token = signToken(
      {
        sub: user.id, username: user.username, role: user.role, name: user.name,
        fn: profile.fullName, cn: profile.className, sid: profile.studentId, em: profile.email
      },
      JWT_SECRET, JWT_TTL_SECONDS
    );
    // Lưu bằng chứng đồng thuận (thời điểm do DB ghi)
    await db.query(
      "INSERT INTO login_consents (user_id, full_name, class_name, student_id, email, consent_text) VALUES ($1, $2, $3, $4, $5, $6)",
      [user.id, profile.fullName, profile.className, profile.studentId || null, profile.email, CONSENT_TEXT]
    );
    return sendJson(res, 200, { success: true, user, profile, token });
  }

  if (pathname === "/api/auth/me" && method === "GET") {
    const auth = requireAuth(req);
    const { rows } = await db.query(
      "SELECT id, username, name, role, department FROM users WHERE id = $1",
      [auth.id]
    );
    if (!rows[0]) throw new HttpError(401, "Tài khoản không còn tồn tại");
    return sendJson(res, 200, { success: true, user: rows[0], profile: auth.profile });
  }

  if (pathname === "/api/users" && method === "GET") {
    requireAuth(req, ACCESS.usersList);
    const { rows } = await db.query("SELECT id, username, name, role, department, created_at FROM users ORDER BY id");
    return sendJson(res, 200, { success: true, users: rows });
  }

  // ---------------- STATS ----------------
  if (pathname === "/api/stats/summary" && method === "GET") {
    requireAuth(req);
    const one = async (sql) => Number((await db.query(sql)).rows[0].count);
    const [totalBookings, pendingBookings, entryEvents, totalDevices, borrowedDevices, lockers] = await Promise.all([
      one("SELECT COUNT(*) AS count FROM bookings"),
      one("SELECT COUNT(*) AS count FROM bookings WHERE status = 'Chờ duyệt'"),
      one("SELECT COUNT(*) AS count FROM entry_logs"),
      one("SELECT COUNT(*) AS count FROM devices"),
      one("SELECT COUNT(DISTINCT device_code) AS count FROM device_loans WHERE status = 'Đang mượn'"),
      db.query("SELECT state FROM lockers").then((r) => r.rows)
    ]);
    return sendJson(res, 200, {
      success: true,
      stats: {
        totalBookings, pendingBookings,
        totalLockers: lockers.length,
        openLockers: lockers.filter((l) => l.state === "open").length,
        entryEvents, totalDevices, borrowedDevices
      }
    });
  }

  // ---------------- BOOKINGS ----------------
  if (pathname === "/api/bookings" && method === "GET") {
    const user = requireAuth(req);
    const { rows } = await db.query("SELECT * FROM bookings ORDER BY id DESC");
    const bookings = rows.map((b) => {
      const { email, student_id, ...rest } = b;
      // Email / mã học sinh chỉ dành cho người quản lý đăng ký
      const item = {
        ...rest, periods: parsePeriods(b.periods),
        ...(ACCESS.bookingManage.includes(user.role) ? { email, student_id } : {})
      };
      // Khách tham quan chỉ thấy khung giờ đã có người đặt, không thấy thông tin cá nhân
      return user.role === "guest" ? { ...item, name: "", class_name: "", purpose: "" } : item;
    });
    return sendJson(res, 200, { success: true, bookings });
  }

  if (pathname === "/api/bookings" && method === "POST") {
    const user = requireAuth(req, ACCESS.bookingCreate);
    const body = await parseBody(req);
    const name = cleanStr(body.name, 100, { required: true, label: "Họ tên" });
    const className = cleanStr(body.className, 100) || "Khách tham quan";
    const purpose = cleanStr(body.purpose, 300) || "Học tập và thực hành STEM";
    const date = cleanStr(body.date, 10);
    const session = body.session;
    const rawPeriods = Array.isArray(body.periods) ? body.periods : [body.periods];
    const requestedPeriods = [...new Set(rawPeriods.map(Number).filter((n) => Number.isInteger(n) && n >= 1 && n <= 10))];

    if (!isValidDate(date) || !["morning", "afternoon"].includes(session) || requestedPeriods.length === 0 || requestedPeriods.length > 8) {
      throw new HttpError(400, "Vui lòng điền đầy đủ thông tin đăng ký.");
    }

    const created = await withTransaction(async (c) => {
      // Khóa theo ngày để hai người không thể đặt trùng cùng lúc
      await c.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`booking:${date}`]);
      const { rows: existing } = await c.query(
        "SELECT periods FROM bookings WHERE date = $1 AND session = $2 AND status != 'Từ chối'",
        [date, session]
      );
      const conflict = existing.some((b) => parsePeriods(b.periods).some((p) => requestedPeriods.includes(Number(p))));
      if (conflict) throw new HttpError(409, "Tiết học này đã có người đăng ký.");

      const { rows } = await c.query(
        `INSERT INTO bookings (name, class_name, date, session, periods, purpose, status, email, student_id)
         VALUES ($1, $2, $3, $4, $5, $6, 'Chờ duyệt', $7, $8) RETURNING *`,
        [
          name, className, date, session, JSON.stringify(requestedPeriods), purpose,
          user.profile.email || null, user.profile.studentId || null // lấy từ phiên đăng nhập, không tin dữ liệu client
        ]
      );
      return rows[0];
    });

    created.periods = parsePeriods(created.periods);
    if (!ACCESS.bookingManage.includes(user.role)) { delete created.email; delete created.student_id; }
    return sendJson(res, 201, { success: true, booking: created, message: "Đăng ký thành công, đang chờ duyệt." });
  }

  const bookingStatusMatch = pathname.match(/^\/api\/bookings\/(\d+)\/status$/);
  if (bookingStatusMatch && method === "PUT") {
    requireAuth(req, ACCESS.bookingManage);
    const { status } = await parseBody(req);
    if (!["Chờ duyệt", "Đã duyệt", "Từ chối"].includes(status)) {
      throw new HttpError(400, "Trạng thái không hợp lệ");
    }
    const result = await db.query(
      "UPDATE bookings SET status = $1, updated_at = TO_CHAR(NOW(), 'YYYY-MM-DD HH24:MI:SS') WHERE id = $2",
      [status, Number(bookingStatusMatch[1])]
    );
    if (result.rowCount === 0) throw new HttpError(404, "Không tìm thấy đăng ký");
    return sendJson(res, 200, { success: true, message: `Đã cập nhật trạng thái thành "${status}"` });
  }

  const bookingDeleteMatch = pathname.match(/^\/api\/bookings\/(\d+)$/);
  if (bookingDeleteMatch && method === "DELETE") {
    requireAuth(req, ACCESS.bookingManage);
    const result = await db.query("DELETE FROM bookings WHERE id = $1", [Number(bookingDeleteMatch[1])]);
    if (result.rowCount === 0) throw new HttpError(404, "Không tìm thấy đăng ký");
    return sendJson(res, 200, { success: true, message: "Đã xóa yêu cầu đăng ký" });
  }

  // ---------------- LOCKERS ----------------
  if (pathname === "/api/lockers" && method === "GET") {
    requireAuth(req);
    const { rows } = await db.query("SELECT * FROM lockers ORDER BY id ASC");
    return sendJson(res, 200, { success: true, lockers: rows });
  }

  const lockerMatch = pathname.match(/^\/api\/lockers\/([a-zA-Z0-9_-]{1,20})$/);
  if (lockerMatch && (method === "PUT" || method === "POST")) {
    const isDevice = isDeviceRequest(req);
    if (!isDevice) requireAuth(req, ACCESS.lockerControl);

    const lockerId = lockerMatch[1].toUpperCase();
    const body = await parseBody(req);
    if (body.state !== undefined && !["open", "closed"].includes(body.state)) {
      throw new HttpError(400, "Trạng thái hộc tủ không hợp lệ");
    }
    const source = cleanStr(body.source, 60) || (isDevice ? "ESP32" : "Mô phỏng");

    const { updated, nextState, name } = await withTransaction(async (c) => {
      const { rows } = await c.query("SELECT * FROM lockers WHERE id = $1 FOR UPDATE", [lockerId]);
      const locker = rows[0];
      if (!locker) throw new HttpError(404, "Không tìm thấy hộc tủ");

      const next = body.state || (locker.state === "open" ? "closed" : "open");
      const { time, date } = nowStrings();
      const { rows: upd } = await c.query(
        "UPDATE lockers SET state = $1, updated_at = $2 WHERE id = $3 RETURNING *",
        [next, time, lockerId]
      );
      await c.query(
        "INSERT INTO locker_logs (locker_id, locker_name, event, source, time, date) VALUES ($1, $2, $3, $4, $5, $6)",
        [locker.id, locker.name, next === "open" ? "Mở kệ" : "Đóng kệ", source, time, date]
      );
      return { updated: upd[0], nextState: next, name: locker.name };
    });

    return sendJson(res, 200, {
      success: true,
      locker: updated,
      message: `Đã cập nhật trạng thái ${name}: ${nextState === "open" ? "Đang mở" : "Đang đóng"}`
    });
  }

  if (pathname === "/api/locker-logs" && method === "GET") {
    requireAuth(req, ACCESS.logsView);
    const { rows } = await db.query("SELECT * FROM locker_logs ORDER BY id DESC LIMIT 100");
    return sendJson(res, 200, { success: true, logs: rows });
  }

  // ---------------- ENTRY LOGS ----------------
  if (pathname === "/api/entry-logs" && method === "GET") {
    requireAuth(req, ACCESS.logsView);
    const { rows } = await db.query("SELECT * FROM entry_logs ORDER BY id DESC LIMIT 100");
    return sendJson(res, 200, { success: true, logs: rows });
  }

  if (pathname === "/api/entry-logs" && method === "POST") {
    if (!isDeviceRequest(req)) requireAuth(req, ACCESS.logsView);
    const body = await parseBody(req);
    const direction = body.direction === "out" ? "out" : "in";
    const count = Math.min(100, Math.max(1, Math.trunc(Number(body.count)) || 1));
    const label = cleanStr(body.label, 200) || (direction === "out" ? "Phát hiện người đi ra" : "Phát hiện người đi vào");
    const camera = cleanStr(body.camera, 100) || "Camera phòng STEM";
    const { time, date } = nowStrings();
    const { rows } = await db.query(
      "INSERT INTO entry_logs (direction, label, count, camera, time, date) VALUES ($1, $2, $3, $4, $5, $6) RETURNING *",
      [direction, label, count, camera, time, date]
    );
    return sendJson(res, 201, { success: true, log: rows[0] });
  }

  // ---------------- DEVICES ----------------
  if (pathname === "/api/devices" && method === "GET") {
    const user = requireAuth(req);
    const { rows } = await db.query("SELECT * FROM devices ORDER BY id ASC");
    return sendJson(res, 200, { success: true, devices: rows.map((d) => maskDevice(d, user)) });
  }

  if (pathname === "/api/devices" && method === "POST") {
    requireAuth(req, ACCESS.deviceEdit);
    const body = await parseBody(req);
    const name = cleanStr(body.name, 300, { required: true, label: "Tên thiết bị" });
    const category = cleanStr(body.category, 100, { required: true, label: "Danh mục" });
    const lockerId = cleanStr(body.locker_id, 20) || "L01";
    const description = cleanStr(body.description, 1000);
    const quantity = Number(body.quantity ?? 1);
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > 100000) {
      throw new HttpError(400, "Số lượng không hợp lệ");
    }

    let code = cleanStr(body.code, 50);
    if (!code) {
      const last = (await db.query("SELECT id FROM devices ORDER BY id DESC LIMIT 1")).rows[0];
      code = "STEM-" + String(((last && last.id) || 0) + 1).padStart(3, "0");
    }
    try {
      const { rows } = await db.query(
        "INSERT INTO devices (code, name, category, locker_id, quantity, available, status, description) VALUES ($1, $2, $3, $4, $5, $5, 'Sẵn sàng', $6) RETURNING *",
        [code, name, category, lockerId, quantity, description]
      );
      return sendJson(res, 201, { success: true, device: rows[0], message: "Đã thêm thiết bị mới" });
    } catch (err) {
      if (err.code === "23505") throw new HttpError(400, "Mã thiết bị đã tồn tại");
      throw err;
    }
  }

  const deviceMatch = pathname.match(/^\/api\/devices\/(\d+)$/);
  if (deviceMatch && method === "PUT") {
    requireAuth(req, ACCESS.deviceEdit);
    const deviceId = Number(deviceMatch[1]);
    const body = await parseBody(req);
    const name = body.name == null ? null : cleanStr(body.name, 300, { required: true, label: "Tên thiết bị" });
    const category = body.category == null ? null : cleanStr(body.category, 100);
    const lockerId = body.locker_id == null ? null : cleanStr(body.locker_id, 20);
    const status = body.status == null ? null : cleanStr(body.status, 30);
    const description = body.description == null ? null : cleanStr(body.description, 1000);
    let quantity = null;
    if (body.quantity != null) {
      quantity = Number(body.quantity);
      if (!Number.isInteger(quantity) || quantity < 0 || quantity > 100000) throw new HttpError(400, "Số lượng không hợp lệ");
    }

    const device = await withTransaction(async (c) => {
      const found = (await c.query("SELECT code FROM devices WHERE id = $1", [deviceId])).rows[0];
      if (!found) throw new HttpError(404, "Không tìm thấy thiết bị");
      await lockDevice(c, found.code);

      const current = (await c.query("SELECT * FROM devices WHERE id = $1 FOR UPDATE", [deviceId])).rows[0];
      const taken = await activeQty(c, current.code);
      const newQty = quantity ?? Number(current.quantity);
      if (newQty < taken) {
        throw new HttpError(409, `Đang có ${taken} thiết bị được mượn, không thể giảm số lượng xuống ${newQty}`);
      }

      const { rows } = await c.query(
        `UPDATE devices SET
           name = COALESCE($1, name), category = COALESCE($2, category), locker_id = COALESCE($3, locker_id),
           quantity = $4, available = $5, status = COALESCE($6, status), description = COALESCE($7, description)
         WHERE id = $8 RETURNING *`,
        [name, category, lockerId, newQty, newQty - taken, status, description, deviceId]
      );
      return rows[0];
    });
    return sendJson(res, 200, { success: true, device, message: "Đã cập nhật thiết bị" });
  }

  if (deviceMatch && method === "DELETE") {
    requireAuth(req, ACCESS.deviceDelete);
    const deviceId = Number(deviceMatch[1]);
    await withTransaction(async (c) => {
      const found = (await c.query("SELECT code FROM devices WHERE id = $1", [deviceId])).rows[0];
      if (!found) throw new HttpError(404, "Không tìm thấy thiết bị");
      await lockDevice(c, found.code);
      if ((await activeQty(c, found.code)) > 0) {
        throw new HttpError(409, "Thiết bị đang được mượn, hãy hoàn trả trước khi xóa");
      }
      await c.query("DELETE FROM devices WHERE id = $1", [deviceId]);
    });
    return sendJson(res, 200, { success: true, message: "Đã xóa thiết bị khỏi danh mục" });
  }

  // ---------------- MƯỢN / TRẢ THIẾT BỊ ----------------
  if (pathname === "/api/loans" && method === "GET") {
    const user = requireAuth(req);
    const { rows } = await db.query("SELECT * FROM device_loans ORDER BY id DESC LIMIT 2000");
    return sendJson(res, 200, { success: true, loans: rows.map((r) => toLoan(r, user)) });
  }

  if (pathname === "/api/loans" && method === "POST") {
    const user = requireAuth(req, ACCESS.deviceBorrow);
    const body = await parseBody(req);
    const code = cleanStr(body.deviceCode, 50, { required: true, label: "Mã thiết bị" });
    const borrower = cleanStr(body.borrower, 100, { required: true, label: "Tên người mượn" });
    const borrowerClass = cleanStr(body.borrowerClass, 100);
    const borrowerPhone = cleanStr(body.borrowerPhone, 20);
    const notes = cleanStr(body.notes, 500);
    const quantity = Number(body.quantity ?? 1);
    if (!Number.isInteger(quantity) || quantity < 1) throw new HttpError(400, "Số lượng mượn không hợp lệ");

    let expected = null;
    if (body.expectedReturnTime) {
      expected = cleanStr(body.expectedReturnTime, 40);
      if (Number.isNaN(parseTime(expected))) throw new HttpError(400, "Hạn trả không hợp lệ");
    }

    const { loan } = await withTransaction((c) =>
      createLoan(c, user, { code, borrower, borrowerClass, borrowerPhone, quantity, expected, notes }, "Trang thiết bị")
    );
    return sendJson(res, 201, { success: true, loan: toLoan(loan, user), message: `Đã ghi nhận mượn thiết bị cho ${borrower}` });
  }

  if (pathname === "/api/loans/return" && method === "POST") {
    const user = requireAuth(req, ACCESS.deviceBorrow);
    const body = await parseBody(req);
    const code = cleanStr(body.deviceCode, 50, { required: true, label: "Mã thiết bị" });
    const loanId = body.loanId == null ? null : Number(body.loanId);
    if (loanId !== null && !Number.isInteger(loanId)) throw new HttpError(400, "Mã lượt mượn không hợp lệ");

    let actual = new Date().toISOString();
    if (body.actualReturnTime) {
      const given = cleanStr(body.actualReturnTime, 40);
      if (!Number.isNaN(parseTime(given))) actual = given;
    }

    const updated = await withTransaction(async (c) => {
      await lockDevice(c, code);
      let sql = "SELECT * FROM device_loans WHERE device_code = $1 AND status = 'Đang mượn'";
      const params = [code];
      if (loanId !== null) { sql += " AND id = $2"; params.push(loanId); }
      let { rows: loans } = await c.query(`${sql} ORDER BY id FOR UPDATE`, params);
      if (loans.length === 0) throw new HttpError(404, "Thiết bị này hiện không có lượt mượn nào đang hoạt động");

      // Học sinh chỉ được trả thiết bị do chính mình mượn
      if (!ACCESS.loansFull.includes(user.role)) {
        loans = loans.filter((l) => l.created_by === user.id);
        if (loans.length === 0) throw new HttpError(403, "Bạn chỉ có thể trả thiết bị do chính mình mượn");
      }

      const meta = await getDeviceMeta(c, code);
      const result = [];
      for (const l of loans) {
        const late = Boolean(l.expected_return_time) && parseTime(actual) > parseTime(l.expected_return_time);
        const { rows } = await c.query(
          "UPDATE device_loans SET actual_return_time = $1, status = $2, return_status = $3 WHERE id = $4 RETURNING *",
          [actual, late ? "Quá hạn" : "Đã hoàn trả", late ? "Trễ hạn" : "Đúng hạn", l.id]
        );
        result.push(rows[0]);
        await adjustShelfForLoan(c, meta, l.quantity, "return", { borrower: l.borrower, borrowerClass: l.borrower_class, actorId: user.id }, "Trang thiết bị");
      }
      if (meta) await syncDeviceRow(c, code, meta.quantity);
      return result;
    });
    return sendJson(res, 200, { success: true, loans: updated.map((r) => toLoan(r, user)), message: "Đã hoàn trả thiết bị vào kệ" });
  }

  // ---------------- KỆ THIẾT BỊ ----------------
  if (pathname === "/api/shelves" && method === "GET") {
    requireAuth(req);
    const { rows } = await db.query("SELECT * FROM shelves ORDER BY id");
    return sendJson(res, 200, { success: true, shelves: rows.map(toShelf) });
  }

  if (pathname === "/api/shelf-logs" && method === "GET") {
    const user = requireAuth(req);
    const { rows } = await db.query("SELECT * FROM shelf_logs ORDER BY id DESC LIMIT 200");
    return sendJson(res, 200, { success: true, logs: rows.map((r) => toShelfLog(r, user)) });
  }

  // Cảm biến trọng lực báo khối lượng (ESP32 + HX711 gửi {weightG}) hoặc mô phỏng trên giao diện ({mode: "full" | "short"})
  const weightMatch = pathname.match(/^\/api\/shelves\/([A-Za-z0-9_-]{1,20})\/weight$/);
  if (weightMatch && (method === "PUT" || method === "POST")) {
    const isDevice = isDeviceRequest(req);
    const user = isDevice ? null : requireAuth(req, ACCESS.shelfControl);
    const body = await parseBody(req);
    if (body.mode !== undefined && !["full", "short"].includes(body.mode)) throw new HttpError(400, "Chế độ mô phỏng không hợp lệ");
    if (body.mode === undefined && !Number.isFinite(Number(body.weightG))) throw new HttpError(400, "Thiếu khối lượng (weightG)");

    const shelf = await withTransaction(async (c) => {
      const { rows } = await c.query("SELECT * FROM shelves WHERE id = $1 FOR UPDATE", [weightMatch[1].toUpperCase()]);
      if (!rows[0]) throw new HttpError(404, "Không tìm thấy kệ");
      const before = toShelf(rows[0]);

      let next;
      if (body.mode === "full") next = before.standardWeightG;
      else if (body.mode === "short") next = Math.min(before.standardWeightG * 0.8, before.thresholdG * 0.9);
      else next = Number(body.weightG);
      next = Math.min(before.standardWeightG * 1.5, Math.max(0, round1(next)));

      const { rows: upd } = await c.query(
        "UPDATE shelves SET current_weight_g = $1, updated_at = $2 WHERE id = $3 RETURNING *",
        [next, nowStrings().time, before.id]
      );
      const after = toShelf(upd[0]);
      // Cảm biến thật gửi liên tục: chỉ ghi nhật ký khi đổi trạng thái hoặc lệch >= 2% khối lượng chuẩn
      const significant = after.complete !== before.complete || Math.abs(next - before.currentWeightG) >= before.standardWeightG * 0.02;
      if (!isDevice || significant) {
        await logShelf(c, after, {
          eventType: "weight", userName: user ? user.profile.fullName || user.name : null,
          className: user ? user.profile.className : null,
          source: isDevice ? cleanStr(body.source, 60) || "Cảm biến HX711" : "Mô phỏng"
        }, user ? user.id : null);
      }
      return after;
    });
    return sendJson(res, 200, { success: true, shelf });
  }

  // Lấy khối lượng hiện tại (kệ đang đầy đủ) làm khối lượng chuẩn
  const calibrateMatch = pathname.match(/^\/api\/shelves\/([A-Za-z0-9_-]{1,20})\/calibrate$/);
  if (calibrateMatch && method === "POST") {
    const user = requireAuth(req, ACCESS.shelfCalibrate);
    const shelf = await withTransaction(async (c) => {
      const { rows } = await c.query("SELECT * FROM shelves WHERE id = $1 FOR UPDATE", [calibrateMatch[1].toUpperCase()]);
      if (!rows[0]) throw new HttpError(404, "Không tìm thấy kệ");
      const current = Number(rows[0].current_weight_g);
      if (!(current > 0)) throw new HttpError(400, "Khối lượng hiện tại bằng 0, không thể đặt làm khối lượng chuẩn");
      const { rows: upd } = await c.query(
        "UPDATE shelves SET standard_weight_g = $1, updated_at = $2 WHERE id = $3 RETURNING *",
        [current, nowStrings().time, rows[0].id]
      );
      const after = toShelf(upd[0]);
      await logShelf(c, after, { eventType: "calibrate", userName: user.profile.fullName || user.name, className: user.profile.className, source: "Web" }, user.id);
      return after;
    });
    return sendJson(res, 200, { success: true, shelf });
  }

  // Quét QR của thiết bị trên kệ → tự động ghi nhận mượn cho người đang đăng nhập
  const scanMatch = pathname.match(/^\/api\/shelves\/([A-Za-z0-9_-]{1,20})\/scan$/);
  if (scanMatch && method === "POST") {
    const user = requireAuth(req, ACCESS.deviceBorrow);
    const body = await parseBody(req);
    const raw = cleanStr(body.qrCode, 300, { required: true, label: "Mã QR" });
    const code = extractDeviceCode(raw);
    if (!code) throw new HttpError(400, "Mã QR không hợp lệ");

    const borrower = user.profile.fullName || user.name || "";
    const borrowerClass = user.profile.className || "";
    if (!borrower) throw new HttpError(400, "Thiếu họ tên người mượn, vui lòng đăng nhập lại");

    const result = await withTransaction(async (c) => {
      const { rows } = await c.query("SELECT * FROM shelves WHERE id = $1", [scanMatch[1].toUpperCase()]);
      if (!rows[0]) throw new HttpError(404, "Không tìm thấy kệ");
      const shelf = toShelf(rows[0]);

      const meta = await getDeviceMeta(c, code);
      if (!meta) throw new HttpError(404, `Mã QR "${code}" không khớp thiết bị nào`);
      if (meta.type !== "main") {
        throw new HttpError(
          400,
          meta.type === "sub"
            ? `"${meta.name}" là linh kiện của bộ ${meta.parentCode || ""}. Hãy quét mã QR của bộ thiết bị chính.`
            : `"${meta.name}" không phải bộ thiết bị chính nên không mượn qua kệ. Hãy mượn ở trang Thiết bị STEM.`
        );
      }
      if (!shelf.lockerIds.includes(meta.locker_id)) {
        throw new HttpError(400, `Thiết bị "${meta.name}" không thuộc ${shelf.name}`);
      }
      return createLoan(c, user, { code, borrower, borrowerClass, quantity: 1 }, "Quét QR");
    });

    return sendJson(res, 201, {
      success: true,
      loan: toLoan(result.loan, user),
      device: { code: result.meta.code, name: result.meta.name },
      shelf: result.shelf,
      message: `Đã ghi nhận mượn thiết bị ${result.meta.name} từ ${result.shelf ? result.shelf.name : ""}`
    });
  }

  // ---------------- XUẤT CSV ----------------
  if (pathname === "/api/export/csv" && method === "GET") {
    const type = url.searchParams.get("type") || "bookings";
    if (!CSV_ACCESS[type]) throw new HttpError(400, "Loại báo cáo không hợp lệ");
    const csvUser = requireAuth(req, CSV_ACCESS[type]);

    const lines = [];
    const add = (cells) => lines.push(cells.map(csvCell).join(","));
    if (type === "bookings") {
      const withContact = ACCESS.bookingManage.includes(csvUser.role); // email chỉ cho người quản lý
      add(["ID", "Người đăng ký", "Lớp/Đơn vị", ...(withContact ? ["Mã học sinh", "Email"] : []), "Ngày", "Buổi", "Tiết", "Mục đích", "Trạng thái", "Thời gian tạo"]);
      const { rows } = await db.query("SELECT * FROM bookings ORDER BY id DESC");
      rows.forEach((r) => add([
        r.id, r.name, r.class_name, ...(withContact ? [r.student_id, r.email] : []),
        r.date, r.session === "morning" ? "Buổi sáng" : "Buổi chiều",
        parsePeriods(r.periods).join("; "), r.purpose, r.status, r.created_at
      ]));
    } else if (type === "devices") {
      add(["Mã TB", "Phân loại", "Thuộc mã bộ", "Tên thiết bị", "Danh mục", "Vị trí hộc tủ", "Tổng số lượng", "Khả dụng", "Đơn vị", "Trạng thái", "Người đang mượn", "Ngày mượn"]);
      const { rows } = await db.query("SELECT * FROM devices ORDER BY id ASC");
      rows.forEach((r) => add([
        r.code, r.type, r.parent_code, r.name, r.category, r.locker_id, r.quantity, r.available,
        r.unit, r.status, r.borrower, r.borrow_date
      ]));
    } else if (type === "shelf-logs") {
      const label = { borrow: "Mượn thiết bị", return: "Hoàn trả thiết bị", weight: "Biến động trọng lượng", calibrate: "Hiệu chuẩn khối lượng chuẩn" };
      add(["ID", "Ngày", "Giờ", "Kệ", "Sự kiện", "Mã thiết bị", "Thiết bị", "Người thực hiện", "Lớp", "Khối lượng (g)", "Trạng thái kệ", "Nguồn"]);
      const { rows } = await db.query("SELECT * FROM shelf_logs ORDER BY id DESC");
      rows.forEach((r) => add([
        r.id, r.date, r.time, r.shelf_name, label[r.event_type] || r.event_type, r.device_code, r.device_name,
        r.user_name, r.class_name, r.weight_g, r.complete ? "Đủ thiết bị" : "Thiếu thiết bị", r.source
      ]));
    } else if (type === "locker-logs") {
      add(["ID", "Kệ", "Sự kiện", "Nguồn", "Thời gian", "Ngày"]);
      const { rows } = await db.query("SELECT * FROM locker_logs ORDER BY id DESC");
      rows.forEach((r) => add([r.id, r.locker_name, r.event, r.source, r.time, r.date]));
    } else {
      add(["ID", "Thời gian", "Ngày", "Hướng", "Mô tả", "Số người", "Camera"]);
      const { rows } = await db.query("SELECT * FROM entry_logs ORDER BY id DESC");
      rows.forEach((r) => add([r.id, r.time, r.date, r.direction === "in" ? "Đi vào" : "Đi ra", r.label, r.count, r.camera]));
    }

    res.writeHead(200, {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="smart_stem_${type}_${Date.now()}.csv"`
    });
    return res.end("\uFEFF" + lines.join("\n") + "\n");
  }

  return sendJson(res, 404, { success: false, message: `Endpoint ${pathname} không tồn tại` });
}

// ------------------------------------------------------------------
// PHỤC VỤ GIAO DIỆN REACT (thư mục dist) — đã chặn truy cập ra ngoài dist
// ------------------------------------------------------------------
const MIME_TYPES = {
  ".html": "text/html; charset=utf-8", ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png",
  ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".ico": "image/x-icon",
  ".pdf": "application/pdf", ".json": "application/json", ".woff2": "font/woff2", ".woff": "font/woff", ".txt": "text/plain; charset=utf-8"
};

function serveStatic(req, res, pathname, method) {
  if (method !== "GET" && method !== "HEAD") {
    return sendJson(res, 404, { success: false, message: "Không tìm thấy" });
  }
  const distDir = path.resolve(__dirname, "../dist");

  let decoded;
  try { decoded = decodeURIComponent(pathname); } catch { decoded = "/"; }
  if (decoded.includes("\0")) return sendJson(res, 400, { success: false, message: "Đường dẫn không hợp lệ" });

  // normalize với "/" đứng đầu → không thể thoát khỏi thư mục dist bằng "../"
  const relative = path.posix.normalize("/" + decoded).replace(/^\/+/, "");
  let filePath = path.join(distDir, relative || "index.html");
  if (filePath !== distDir && !filePath.startsWith(distDir + path.sep)) {
    return sendJson(res, 403, { success: false, message: "Không có quyền truy cập" });
  }

  const isFile = (p) => fs.existsSync(p) && fs.statSync(p).isFile();
  if (!isFile(filePath)) {
    // File có đuôi (js, css, png...) mà không tồn tại → 404. Còn lại là route của React → index.html
    if (path.extname(relative)) return sendJson(res, 404, { success: false, message: "Không tìm thấy" });
    filePath = path.join(distDir, "index.html");
    if (!isFile(filePath)) return sendJson(res, 404, { success: false, message: "Chưa build giao diện (chạy npm run build)" });
  }

  const ext = path.extname(filePath);
  const headers = { "Content-Type": MIME_TYPES[ext] || "application/octet-stream" };
  headers["Cache-Control"] = filePath.includes(`${path.sep}assets${path.sep}`)
    ? "public, max-age=31536000, immutable"
    : "no-cache";
  res.writeHead(200, headers);
  if (method === "HEAD") return res.end();
  return fs.createReadStream(filePath).pipe(res);
}

// ------------------------------------------------------------------
// SERVER
// ------------------------------------------------------------------
await initDatabase();

const server = http.createServer(async (req, res) => {
  applyCommonHeaders(req, res);
  if (req.method === "OPTIONS") {
    res.writeHead(204);
    return res.end();
  }

  try {
    const url = new URL(req.url, "http://localhost");
    if (url.pathname.startsWith("/api/")) {
      res.setHeader("Cache-Control", "no-store");
      return await handleApi(req, res, url.pathname, url, req.method);
    }
    return serveStatic(req, res, url.pathname, req.method);
  } catch (error) {
    if (error instanceof HttpError) {
      return sendJson(res, error.status, { success: false, message: error.message });
    }
    console.error("Server Error:", error);
    return sendJson(res, 500, { success: false, message: "Lỗi máy chủ nội bộ" });
  }
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`[Smart STEM Backend] Server dang chay tai: http://localhost:${PORT}`);
  console.log("[Smart STEM Backend] Ket noi du lieu dam may: Supabase PostgreSQL");
  if (!DEVICE_API_KEY) console.log("[Smart STEM Backend] Chua dat DEVICE_API_KEY: ESP32/camera AI se khong gui duoc du lieu.");
});