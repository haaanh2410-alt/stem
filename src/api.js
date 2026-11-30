const API_BASE = "/api";
const TOKEN_KEY = "stem-token";

// Token chỉ lưu trong sessionStorage: đóng tab là phải đăng nhập lại.
export function getToken() {
  try { return sessionStorage.getItem(TOKEN_KEY); } catch { return null; }
}

// Đọc nội dung (payload) của token CHỈ để giao diện biết vai trò đã xác thực.
// Chữ ký thật do máy chủ kiểm tra: sửa token trên trình duyệt thì mọi lệnh gọi API đều bị từ chối (401).
export function getTokenPayload() {
  try {
    const token = getToken();
    const part = token ? token.split(".")[1] : null;
    if (!part) return null;
    const b64 = part.replace(/-/g, "+").replace(/_/g, "/");
    const padded = b64 + "=".repeat((4 - (b64.length % 4)) % 4);
    const bytes = Uint8Array.from(atob(padded), (c) => c.charCodeAt(0));
    const payload = JSON.parse(new TextDecoder().decode(bytes));
    if (payload.exp && payload.exp < Date.now() / 1000) return null;
    return payload;
  } catch {
    return null;
  }
}

export const getTokenRole = () => (getTokenPayload() || {}).role || null;

function setToken(token) {
  try { sessionStorage.setItem(TOKEN_KEY, token); } catch { /* bỏ qua */ }
}

export function clearSession() {
  try {
    sessionStorage.removeItem(TOKEN_KEY);
    sessionStorage.removeItem("stem-current-user");
    sessionStorage.removeItem("stem-profile");
  } catch { /* bỏ qua */ }
}

function handleUnauthorized(endpoint) {
  // Đăng nhập sai (401 từ /auth/login) không phải là hết phiên
  if (endpoint === "/auth/login" || !getToken()) return;
  clearSession();
  window.dispatchEvent(new Event("stem-auth-expired"));
}

async function request(endpoint, options = {}) {
  try {
    const token = getToken();
    const res = await fetch(`${API_BASE}${endpoint}`, {
      ...options,
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...options.headers
      }
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      if (res.status === 401) handleUnauthorized(endpoint);
      const error = new Error(data.message || `Lỗi máy chủ (${res.status})`);
      error.status = res.status;
      throw error;
    }
    return data;
  } catch (err) {
    console.warn(`[API] Không kết nối được ${endpoint}:`, err.message);
    throw err;
  }
}

export const api = {
  // Auth
  login: async (username, password, profile) => {
    const data = await request("/auth/login", { method: "POST", body: JSON.stringify({ username, password, profile }) });
    if (data.token) setToken(data.token);
    return data;
  },
  me: () => request("/auth/me"),
  getUsers: () => request("/users"),

  // Stats
  getStats: () => request("/stats/summary"),

  // Bookings
  getBookings: () => request("/bookings"),
  createBooking: (booking) =>
    request("/bookings", { method: "POST", body: JSON.stringify(booking) }),
  updateBookingStatus: (id, status) =>
    request(`/bookings/${id}/status`, { method: "PUT", body: JSON.stringify({ status }) }),
  deleteBooking: (id) =>
    request(`/bookings/${id}`, { method: "DELETE" }),

  // Kệ thiết bị (cảm biến trọng lực + quét QR)
  getShelves: () => request("/shelves"),
  getShelfLogs: () => request("/shelf-logs"),
  setShelfWeight: (id, payload) =>
    request(`/shelves/${id}/weight`, { method: "PUT", body: JSON.stringify(payload) }),
  calibrateShelf: (id) =>
    request(`/shelves/${id}/calibrate`, { method: "POST" }),
  scanShelf: (id, qrCode) =>
    request(`/shelves/${id}/scan`, { method: "POST", body: JSON.stringify({ qrCode }) }),

  // Entry logs
  getEntryLogs: () => request("/entry-logs"),
  createEntryLog: (entry) =>
    request("/entry-logs", { method: "POST", body: JSON.stringify(entry) }),

  // Devices
  getDevices: () => request("/devices"),
  createDevice: (device) =>
    request("/devices", { method: "POST", body: JSON.stringify(device) }),
  updateDevice: (id, device) =>
    request(`/devices/${id}`, { method: "PUT", body: JSON.stringify(device) }),
  deleteDevice: (id) =>
    request(`/devices/${id}`, { method: "DELETE" }),

  // Mượn / trả (dữ liệu nằm trên server, dùng chung cho mọi máy)
  getLoans: () => request("/loans"),
  borrowDevice: (payload) =>
    request("/loans", { method: "POST", body: JSON.stringify(payload) }),
  returnDevice: (payload) =>
    request("/loans/return", { method: "POST", body: JSON.stringify(payload) }),

  // Xuất CSV: phải gửi kèm token nên tải qua fetch rồi mới lưu thành file
  downloadCsv: async (type) => {
    const res = await fetch(`${API_BASE}/export/csv?type=${encodeURIComponent(type)}`, {
      headers: { Authorization: `Bearer ${getToken() || ""}` }
    });
    if (!res.ok) {
      if (res.status === 401) handleUnauthorized("/export/csv");
      const data = await res.json().catch(() => ({}));
      throw new Error(data.message || `Lỗi máy chủ (${res.status})`);
    }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `smart_stem_${type}_${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  }
};