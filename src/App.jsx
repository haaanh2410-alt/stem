import React, { useEffect, useMemo, useState, useRef } from "react";
import {
  translations,
  translateLockerName,
  translateLockerLocation,
  translateEntryLabel,
  translateCameraSource,
  translateDeviceDesc
} from "./translations";
import {
  Activity, Archive, CalendarDays, Camera, CheckCircle2, ChevronRight, Cpu,
  DoorOpen, FileSpreadsheet, History, LayoutDashboard, Menu, Package,
  Plus, ShieldCheck, Users, Video, X, Lock, LockOpen, Clock3, ClipboardList,
  ArrowDownToLine, ArrowUpFromLine, AlertCircle, Search, Filter, Download,
  LogIn, LogOut, RefreshCw, Trash2, Edit, Play, Square, VideoOff,
  ChevronDown, ChevronUp, Layers, Box, Clock, Calendar, RotateCcw, Check
} from "lucide-react";
import { api, getToken, getTokenRole, clearSession } from "./api.js";
import { INITIAL_EQUIPMENT_DATA } from "./equipmentData.js";
import WeeklySchedule from "./WeeklySchedule";
import ShelvesPage from "./ShelvesPage.jsx";
import { LoginScreen } from "./LoginGate.jsx";

const sessionInfo = {
  morning: {
    label: "Buổi sáng",
    labelEn: "Morning",
    periods: 5,
    times: ["07:00–07:45", "07:50–08:35", "08:40–09:25", "09:40–10:25", "10:30–11:15"]
  },
  afternoon: {
    label: "Buổi chiều",
    labelEn: "Afternoon",
    periods: 3,
    times: ["13:00–13:45", "13:50–14:35", "14:40–15:25"]
  }
};

const navItems = [
  ["Tổng quan", "dashboard", LayoutDashboard, ["admin", "principal", "manager", "teacher", "student", "guest"]],
  ["Đăng ký lịch", "booking", CalendarDays, ["admin", "manager", "teacher", "student", "guest"]],
  ["Quản lý đăng ký", "manage", ClipboardList, ["admin", "manager"]],
  ["Kệ thiết bị", "shelves", Archive, ["admin", "principal", "manager", "teacher", "student"]],
  ["Camera tổng quan", "camera", Camera, ["admin", "principal", "manager"]],
  ["Thiết bị STEM", "devices", Package, ["admin", "manager", "teacher", "student"]],
  ["Báo cáo thống kê", "reports", FileSpreadsheet, ["admin", "principal", "manager"]]
];

function canAccessPage(pageKey, role) {
  const item = navItems.find((x) => x[1] === pageKey);
  return item ? item[3].includes(role) : false;
}

// Vai trò đã được máy chủ xác thực (nằm trong token). Chỉ admin được xem/dùng hệ thống bằng vai trò khác;
// mọi tài khoản còn lại chỉ dùng đúng vai trò của mình. Máy chủ vẫn tự kiểm tra quyền ở từng API.
const ALL_ROLES = ["admin", "principal", "teacher", "manager", "student", "guest"];
function canSwitchToRole(verifiedRole, targetRole) {
  if (!verifiedRole || !ALL_ROLES.includes(targetRole)) return false;
  return verifiedRole === "admin" || targetRole === verifiedRole;
}

// Trang "Quản lí kệ": điều khiển kệ và xem nhật ký là hai quyền khác nhau (khớp với máy chủ)
const SHELF_CONTROL_ROLES = ["admin", "manager", "teacher"];
const LOG_VIEW_ROLES = ["admin", "principal", "manager"];
const canControlShelves = (role) => SHELF_CONTROL_ROLES.includes(role);
const canViewLogs = (role) => LOG_VIEW_ROLES.includes(role);

// Tải CSV qua API có xác thực (thẻ <a href> thường không gửi được token)
function handleCsv(e, type) {
  e.preventDefault();
  api.downloadCsv(type).catch((err) => window.alert(err.message));
}

// Dữ liệu dự phòng khi chưa tải được từ máy chủ (2 kệ có cảm biến trọng lực)
const DEFAULT_SHELVES = [
  { id: "S01", name: "Kệ 01", location: "Khu thiết bị điện tử & đo lường", lockerIds: ["L01", "L02", "L04", "L05"], standardWeightG: 1000, minRatio: 0.98, thresholdG: 980, currentWeightG: 1000, complete: true, updatedAt: "--:--" },
  { id: "S02", name: "Kệ 02", location: "Khu vật tư tiêu hao & Robot", lockerIds: ["L06", "L07", "L08"], standardWeightG: 1000, minRatio: 0.98, thresholdG: 980, currentWeightG: 1000, complete: true, updatedAt: "--:--" }
];

const mockUsers = [
  { id: 1, username: "admin", name: "Trần Hà Anh", role: "admin", department: "Quản trị hệ thống", departmentEn: "System Administration" },
  { id: 2, username: "Principal", name: "Cô Phạm Thị Thuận", role: "principal", department: "Hiệu Trưởng", departmentEn: "Principal" },
  { id: 3, username: "teacher", name: "Cô Trần Thị Lan", role: "teacher", department: "Giáo viên Tin học - STEM", departmentEn: "Computer Science & STEM Teacher" },
  { id: 4, username: "manager", name: "Mai Hồng Loan", role: "manager", department: "Quản lí Phòng STEM", departmentEn: "STEM Lab Manager" },
  { id: 5, username: "student", name: "Trần Hà Anh", role: "student", department: "Lớp 11 Tin", departmentEn: "Class 11 CS" },
  { id: 6, username: "guest", name: "Bông", role: "guest", department: "Khách tham quan", departmentEn: "Visitor / Guest" }
];

// Ghép thông tin từ máy chủ với phần hiển thị song ngữ (departmentEn) của giao diện
// profile (họ tên, lớp, mã học sinh, email) do người dùng nhập ở màn hình đăng nhập sẽ thay cho tên/lớp mặc định của tài khoản vai trò
function withUiProfile(user, profile) {
  const extra = mockUsers.find((u) => u.username === user.username) || {};
  const merged = { ...extra, ...user };
  if (!profile) return merged;
  return {
    ...merged,
    name: profile.fullName || merged.name,
    department: profile.className || merged.department,
    departmentEn: profile.className || merged.departmentEn,
    studentId: profile.studentId || "",
    email: profile.email || ""
  };
}

function readStoredProfile() {
  try { return JSON.parse(sessionStorage.getItem("stem-profile") || "null"); } catch { return null; }
}

function storeProfile(profile) {
  try { if (profile) sessionStorage.setItem("stem-profile", JSON.stringify(profile)); } catch { /* bỏ qua */ }
}

// Áp dữ liệu mượn/trả từ máy chủ lên danh mục thiết bị: số lượng còn lại, người mượn, lịch sử
function applyLoans(devices, loans) {
  if (!loans) return devices;
  const byCode = new Map();
  for (const l of loans) {
    if (!byCode.has(l.deviceCode)) byCode.set(l.deviceCode, []);
    byCode.get(l.deviceCode).push(l); // máy chủ trả mới nhất trước
  }
  return devices.map((d) => {
    const list = byCode.get(d.code) || [];
    const active = list.filter((l) => l.status === "Đang mượn");
    const taken = active.reduce((sum, l) => sum + l.quantity, 0);
    const available = Math.max(0, (Number(d.quantity) || 0) - taken);
    const latest = active[0];
    const idleStatus = d.status === "Đang mượn" || d.status === "Đang sử dụng" ? "Sẵn sàng" : d.status;

    if (!latest) {
      return {
        ...d, available, status: idleStatus, borrowHistory: list,
        borrower: null, borrowerClass: null, borrowerPhone: null, borrowTime: null, expectedReturnTime: null
      };
    }
    return {
      ...d, available, borrowHistory: list,
      status: available === 0 ? "Đang mượn" : idleStatus,
      borrower: latest.borrower, borrowerClass: latest.borrowerClass, borrowerPhone: latest.borrowerPhone,
      borrowTime: latest.borrowTime, expectedReturnTime: latest.expectedReturnTime
    };
  });
}

export default function App() {
  const [lang, setLang] = useState("vi"); // "vi" | "en"
  const t = translations[lang] || translations.vi;
  const isEn = lang === "en";

  const [page, setPage] = useState("dashboard");
  const [mobileNav, setMobileNav] = useState(false);
  useEffect(() => {
    document.body.classList.toggle("nav-open", mobileNav);
    const onKey = (e) => { if (e.key === "Escape") setMobileNav(false); };
    window.addEventListener("keydown", onKey);
    return () => { document.body.classList.remove("nav-open"); window.removeEventListener("keydown", onKey); };
  }, [mobileNav]);
  const [notice, setNotice] = useState("");
  const [noticeType, setNoticeType] = useState("success");

  // User Auth State
  // Mặc định chưa đăng nhập (null): phải qua màn hình đăng nhập + nhập mã mới vào được hệ thống.
  // Phiên đăng nhập chỉ lưu trong sessionStorage nên đóng tab là phải đăng nhập lại.
  const [currentUser, setCurrentUser] = useState(() => {
    try {
      localStorage.removeItem("stem-current-user"); // xóa phiên cũ (bản trước tự đăng nhập quản trị)
      if (!getToken()) return null; // không có token hợp lệ → bắt buộc đăng nhập lại
      const saved = JSON.parse(sessionStorage.getItem("stem-current-user") || "null");
      if (!saved) return null;
      const user = withUiProfile(saved);
      const verified = getTokenRole();
      return verified && !canSwitchToRole(verified, user.role) ? { ...user, role: verified } : user;
    } catch {
      return null;
    }
  });
  const isLoggedIn = Boolean(currentUser);
  const [showAuthModal, setShowAuthModal] = useState(false);

  // Core Data States
  const [bookings, setBookings] = useState([]);
  const [shelves, setShelves] = useState(DEFAULT_SHELVES);
  const [shelfLogs, setShelfLogs] = useState([]);
  const [entryLogs, setEntryLogs] = useState([]);
  const [devices, setDevices] = useState(() => {
    try {
      const saved = localStorage.getItem("stem-equipment-v2");
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed) && parsed.length >= 100) return parsed;
      }
    } catch (e) {}
    return INITIAL_EQUIPMENT_DATA;
  });
  const [loans, setLoans] = useState(null); // null = chưa tải từ máy chủ
  const [backendOnline, setBackendOnline] = useState(true);
  const devicesView = useMemo(() => applyLoans(devices, loans), [devices, loans]);

  // Sync devices to localStorage
  useEffect(() => {
    if (devices && devices.length > 0) {
      try {
        localStorage.setItem("stem-equipment-v2", JSON.stringify(devices));
      } catch (e) {}
    }
  }, [devices]);

  // Load all data on mount and refresh
  async function loadData() {
    try {
      // Chỉ tải nhật ký nếu vai trò hiện tại được phép xem (máy chủ sẽ từ chối các vai trò khác)
      const canSeeLogs = canViewLogs(currentUser?.role); // nhật ký ra/vào
      const needShelfLogs = canAccessPage("shelves", currentUser?.role) || canAccessPage("reports", currentUser?.role);
      const [bRes, lRes, llRes, eRes, dRes, loRes] = await Promise.allSettled([
        api.getBookings(),
        api.getShelves(),
        needShelfLogs ? api.getShelfLogs() : Promise.resolve({}),
        canSeeLogs ? api.getEntryLogs() : Promise.resolve({}),
        api.getDevices(),
        api.getLoans()
      ]);

      if (bRes.status === "fulfilled" && bRes.value.bookings) {
        setBookings(bRes.value.bookings);
        setBackendOnline(true);
      } else {
        setBackendOnline(false);
      }
      if (lRes.status === "fulfilled" && lRes.value.shelves) setShelves(lRes.value.shelves);
      if (llRes.status === "fulfilled" && llRes.value.logs) setShelfLogs(llRes.value.logs);
      if (eRes.status === "fulfilled" && eRes.value.logs) setEntryLogs(eRes.value.logs);
      if (dRes.status === "fulfilled" && dRes.value.devices && dRes.value.devices.length >= 100) {
        setDevices(dRes.value.devices);
      }
      if (loRes.status === "fulfilled" && loRes.value.loans) setLoans(loRes.value.loans);
    } catch (err) {
      console.warn("Backend offline, using local fallback:", err);
      setBackendOnline(false);
    }
  }

  useEffect(() => {
    if (!isLoggedIn) return;
    loadData();
    const interval = setInterval(loadData, 5000); // Polling for sync
    return () => clearInterval(interval);
  }, [isLoggedIn, currentUser?.role]);

  // Xác nhận phiên với máy chủ khi mở lại trang
  useEffect(() => {
    if (!currentUser) return;
    api.me().then((res) => { if (res?.user) setCurrentUser(withUiProfile(res.user, res.profile || readStoredProfile())); }).catch(() => {});
  }, []);

  // Token hết hạn / không hợp lệ → quay về màn hình đăng nhập
  useEffect(() => {
    window.addEventListener("stem-auth-expired", resetSession);
    return () => window.removeEventListener("stem-auth-expired", resetSession);
  }, []);

  // Lớp bảo vệ thứ hai ở giao diện: nếu vai trò trong state không khớp quyền đã xác thực (vd. sửa state bằng
  // công cụ nhà phát triển) thì lập tức trả về đúng vai trò của tài khoản. Admin được đổi sang mọi vai trò.
  useEffect(() => {
    if (!currentUser) return;
    const verified = getTokenRole();
    if (verified && !canSwitchToRole(verified, currentUser.role)) {
      setCurrentUser((prev) => (prev ? { ...prev, role: verified } : prev));
      setPage("dashboard");
    }
  }, [currentUser?.role]);

  async function refreshLoans() {
    try {
      const res = await api.getLoans();
      if (res.loans) setLoans(res.loans);
    } catch (err) { /* lần polling kế tiếp sẽ thử lại */ }
  }

  useEffect(() => {
    if (!currentUser) return;
    try {
      sessionStorage.setItem("stem-current-user", JSON.stringify(currentUser));
    } catch (e) {}
    if (!canAccessPage(page, currentUser.role)) {
      setPage("dashboard");
    }
  }, [currentUser, page]);

  function notify(msg, type = "success") {
    setNotice(msg);
    setNoticeType(type);
    setTimeout(() => setNotice(""), 6000);
  }

  // --- Handlers ---
async function handleAddBooking(form) {
  try {
    const res = await api.createBooking(form);

    if (!res.success || !res.booking) {
      notify(
        res.message || (isEn ? "Unable to submit booking." : "Không thể đăng ký lịch."),
        "error"
      );
      return false;
    }

    setBookings(prev => [
      res.booking,
      ...prev.filter(b => b.id !== res.booking.id)
    ]);

    notify(t.schedule.successAlert);

    return true;

  } catch (err) {
    console.error("Add booking error:", err);

    notify(
      err.message || (isEn ? "Room booking error" : "Lỗi đăng ký lịch phòng"),
      "error"
    );

    return false;
  }
}

 async function handleUpdateBookingStatus(id, status) {
  try {
    const res = await api.updateBookingStatus(id, status);

    if (!res.success) {
      notify(
        res.message || (isEn ? "Unable to update booking status." : "Không thể cập nhật trạng thái lịch."),
        "error"
      );
      return false;
    }

    setBookings(prev =>
      prev.map(b =>
        String(b.id) === String(id)
          ? { ...b, status }
          : b
      )
    );

    const statusLabel = t.statuses[status] || status;

    notify(
      isEn
        ? `Updated booking status to: ${statusLabel}`
        : `Đã cập nhật trạng thái đăng ký thành: ${statusLabel}`
    );

    return true;

  } catch (err) {
    console.error("Update booking error:", err);
    notify(err.message || (isEn ? "Error updating booking status" : "Lỗi duyệt lịch"), "error");
    return false;
  }
}
  async function handleDeleteBooking(id) {
    const confirmMsg = isEn ? "Are you sure you want to delete this booking?" : "Bạn có chắc chắn muốn xóa lượt đăng ký này?";
    if (!window.confirm(confirmMsg)) return;
    try {
      await api.deleteBooking(id);
      setBookings(prev => prev.filter(b => b.id !== id));
      notify(isEn ? "Booking request deleted" : "Đã xóa lượt đăng ký");
    } catch (err) {
      notify(err.message, "error");
    }
  }

  // ---- Kệ thiết bị: cảm biến trọng lực + quét QR ----
  async function refreshShelves() {
    try {
      const [sRes, lRes] = await Promise.allSettled([api.getShelves(), api.getShelfLogs()]);
      if (sRes.status === "fulfilled" && sRes.value.shelves) setShelves(sRes.value.shelves);
      if (lRes.status === "fulfilled" && lRes.value.logs) setShelfLogs(lRes.value.logs);
    } catch (err) { /* lần polling kế tiếp sẽ thử lại */ }
  }

  // Các hàm dưới đây để lỗi nổi lên cho ShelvesPage hiển thị trên banner của trang kệ
  async function handleShelfSimulate(id, mode) {
    const res = await api.setShelfWeight(id, { mode });
    if (res.shelf) setShelves((prev) => prev.map((s) => (s.id === id ? res.shelf : s)));
    refreshShelves();
    return res;
  }

  async function handleShelfCalibrate(id) {
    const res = await api.calibrateShelf(id);
    if (res.shelf) setShelves((prev) => prev.map((s) => (s.id === id ? res.shelf : s)));
    refreshShelves();
    return res;
  }

  async function handleShelfScan(id, code) {
    const res = await api.scanShelf(id, code);
    await Promise.all([refreshLoans(), refreshShelves()]); // đồng bộ ngay danh sách thiết bị + kệ + nhật ký
    return res;
  }

  async function handleAddEntryLog(direction, label, count = 1) {
    try {
      const res = await api.createEntryLog({ direction, label, count, camera: isEn ? "STEM Room AI Camera" : "Camera AI phòng STEM" });
      if (res.success) {
        setEntryLogs(prev => [res.log, ...prev]);
        notify(isEn ? `Recorded event: ${label} (${count} people)` : `Đã ghi nhận sự kiện: ${label} (${count} người)`);
      }
    } catch (err) {
      notify(isEn ? "Error recording camera event" : "Lỗi ghi nhận sự kiện camera", "error");
    }
  }

  // Devices handlers
  async function handleAddDevice(dev) {
    try {
      const res = await api.createDevice(dev);
      if (res.success) {
        setDevices(prev => [...prev, res.device]);
        notify(isEn ? `Added new equipment: ${res.device.name}` : `Đã thêm thiết bị mới: ${res.device.name}`);
        return true;
      }
    } catch (err) {
      notify(err.message, "error");
      return false;
    }
  }

  async function handleUpdateDevice(id, data) {
    try {
      const res = await api.updateDevice(id, data);
      if (res.success) {
        setDevices(prev => prev.map(d => d.id === id ? { ...d, ...res.device } : d));
        notify(isEn ? "Updated equipment info" : "Đã cập nhật thông tin thiết bị");
        return true;
      }
    } catch (err) {
      notify(err.message, "error");
      return false;
    }
  }

  async function handleDeleteDevice(id) {
    const confirmMsg = isEn ? "Are you sure you want to delete this equipment from the system?" : "Bạn có chắc chắn muốn xóa thiết bị này khỏi hệ thống?";
    if (!window.confirm(confirmMsg)) return;
    try {
      await api.deleteDevice(id);
      setDevices(prev => prev.filter(d => d.id !== id));
      notify(isEn ? "Equipment removed from inventory" : "Đã xóa thiết bị khỏi danh mục");
    } catch (err) {
      notify(err.message, "error");
    }
  }

  async function handleBorrowDevice(id, borrowData) {
    const device = devices.find((d) => d.id === id);
    if (!device) {
      notify(isEn ? "Equipment not found" : "Không tìm thấy thiết bị", "error");
      return false;
    }
    const data = typeof borrowData === "string" ? { borrower: borrowData } : (borrowData || {});
    try {
      const res = await api.borrowDevice({
        deviceCode: device.code,
        borrower: data.borrower || "",
        borrowerClass: data.borrowerClass || "",
        borrowerPhone: data.borrowerPhone || "",
        quantity: Number(data.quantity) || 1,
        expectedReturnTime: data.expectedReturnTime || null,
        notes: data.notes || ""
      });
      if (!res.success) throw new Error(res.message || "Error");
      await Promise.all([refreshLoans(), refreshShelves()]);
      notify(isEn ? `Lent equipment to ${data.borrower}` : `Đã cho mượn thiết bị cho ${data.borrower}`);
      return true;
    } catch (err) {
      notify(err.message, "error");
      await refreshLoans(); // dữ liệu có thể đã đổi (vd. người khác vừa mượn hết)
      return false;
    }
  }

  async function handleReturnDevice(id, returnData = {}) {
    const device = devices.find((d) => d.id === id);
    if (!device) {
      notify(isEn ? "Equipment not found" : "Không tìm thấy thiết bị", "error");
      return false;
    }
    try {
      const res = await api.returnDevice({
        deviceCode: device.code,
        actualReturnTime: returnData?.actualReturnTime || null
      });
      if (!res.success) throw new Error(res.message || "Error");
      await Promise.all([refreshLoans(), refreshShelves()]);
      notify(isEn ? "Returned equipment to its shelf" : "Đã hoàn trả thiết bị vào kệ");
      return true;
    } catch (err) {
      notify(err.message, "error");
      await refreshLoans();
      return false;
    }
  }

  const pending = useMemo(() => bookings.filter(b => b.status === "Chờ duyệt").length, [bookings]);
  const shortShelves = shelves.filter((x) => !x.complete).length;
  const deviceSlots = useMemo(
    () => shelves.flatMap((sh) => (sh.lockerIds || []).map((id) => ({ id, shelfName: sh.name }))),
    [shelves]
  );

  function handleLogin(user, profile) {
    storeProfile(profile);
    user = withUiProfile(user, profile);
    setCurrentUser(user);
    setPage("dashboard");
    const roleName = t.roles[user.role] || user.role;
    notify(t.auth.loginSuccess.replace("{role}", roleName));
  }

  // Dọn trạng thái giao diện khi kết thúc phiên (đăng xuất hoặc token hết hạn)
  function resetSession() {
    setCurrentUser(null);
    setShowAuthModal(false);
    setMobileNav(false);
    setPage("dashboard");
    setNotice("");
    setLoans(null);
    setBookings([]);
    setShelfLogs([]);
    setEntryLogs([]);
  }

  function handleLogout() {
    clearSession(); // xóa token, hồ sơ và người dùng trong sessionStorage
    resetSession();
  }

  // Đổi vai trò: kiểm tra lại quyền ngay tại đây (không dựa vào việc nút có hiện hay không)
  function handleSwitchRole(targetRole) {
    if (!canSwitchToRole(getTokenRole(), targetRole)) {
      notify(t.auth.switchBlocked, "error");
      return;
    }
    setCurrentUser((prev) => (prev ? { ...prev, role: targetRole } : prev));
    if (!canAccessPage(page, targetRole)) setPage("dashboard");
    setShowAuthModal(false);
    notify(t.auth.switchedTo.replace("{role}", t.roles[targetRole] || targetRole));
  }

  // Chưa đăng nhập -> chỉ hiển thị màn hình đăng nhập, chưa render giao diện chính
  if (!currentUser) {
    return (
      <LoginScreen
        users={mockUsers}
        lang={lang}
        onToggleLang={() => setLang(lang === "vi" ? "en" : "vi")}
        onLogin={handleLogin}
      />
    );
  }

  const verifiedRole = getTokenRole();
  const isAdminAccount = verifiedRole === "admin"; // chỉ admin mới có bộ chuyển vai trò
  const viewingAs = isAdminAccount && currentUser.role !== "admin";

  return (
    <div className="app-shell">
      {/* Sidebar */}
      <aside className={`sidebar ${mobileNav ? "open" : ""}`}>
        <div className="brand">
          <div className="brand-icon"><Cpu size={23} /></div>
          <div><strong>SMART STEM</strong><span>ROOM MANAGEMENT</span></div>
          <button className="close-nav" onClick={() => setMobileNav(false)}><X size={19}/></button>
        </div>
        <div className="side-label">{t.common.workspace}</div>
        <nav>
          {navItems.filter((item) => item[3].includes(currentUser.role)).map(([label, key, Icon]) => (
            <button key={key} className={`nav-item ${page === key ? "active" : ""}`}
              onClick={() => { setPage(key); setMobileNav(false); }}>
              <Icon size={18}/><span>{t.nav[key] || label}</span>
              {key === "manage" && pending > 0 && <b className="nav-count">{pending}</b>}
              {key === "shelves" && shortShelves > 0 && <b className="nav-count" style={{ background: "#dc3c3c", color: "#fff" }}>{shortShelves}</b>}
            </button>
          ))}
        </nav>
        <div className="sidebar-bottom">
          {/* Chuyển ngôn ngữ (đã chuyển từ thanh trên xuống đây) */}
          <button
            type="button"
            className="user-selector-btn sidebar-lang"
            onClick={() => setLang(lang === "vi" ? "en" : "vi")}
            title={isEn ? "Switch Language" : "Chuyển đổi ngôn ngữ"}
          >
            {lang === "vi" ? "🇻🇳 VI" : "🇬🇧 EN"}
          </button>
          <div
            className="user-mini"
            onClick={isAdminAccount ? () => setShowAuthModal(true) : undefined}
            style={isAdminAccount ? { cursor: "pointer" } : undefined}
            title={isAdminAccount ? (isEn ? "Click to switch role" : "Nhấn để đổi vai trò") : undefined}
          >
            <div className="avatar">{currentUser.name.slice(0, 2).toUpperCase()}</div>
            <div>
              <b>{currentUser.name}</b>
              <span>
                {t.roles[currentUser.role] || currentUser.role}
                {viewingAs ? ` · ${t.auth.viewingAs}` : ""}
              </span>
            </div>
          </div>
          <div className="sidebar-note">{t.common.version}</div>
        </div>
      </aside>
      <div className={`sidebar-backdrop ${mobileNav ? "show" : ""}`} onClick={() => setMobileNav(false)} />

      {/* Main Container */}
      <main className="main">
        <header className="topbar">
          <button className="menu-btn" onClick={() => setMobileNav(true)}><Menu/></button>
          <div className="breadcrumb">
            SMART STEM ROOM <ChevronRight size={14}/> <b>{t.nav[page] || navItems.find(x => x[1] === page)?.[0] || t.common.system}</b>
          </div>
          <div className="top-right">
            <button type="button" className="user-selector-btn logout-btn" onClick={handleLogout} aria-label={t.common.logout}>
              <LogOut size={15}/>
              <span>{t.common.logout}</span>
            </button>
          </div>
        </header>

        <div className="content">
          {notice && (
            <div className="notice" style={noticeType === "error" ? { background: "#ffebee", color: "#c62828" } : {}}>
              <CheckCircle2 size={17}/>
              <span>{notice}</span>
              <button onClick={() => setNotice("")}><X size={16}/></button>
            </div>
          )}

          {page === "dashboard" && (
            <Dashboard
              bookings={bookings}
              pending={pending}
              shelves={shelves}
              entryLogs={entryLogs}
              devices={devicesView}
              backendOnline={backendOnline}
              currentUser={currentUser}
              onNavigate={(target) => {
                if (canAccessPage(target, currentUser.role)) setPage(target);
              }}
              lang={lang}
            />
          )}

          {page === "booking" && canAccessPage("booking", currentUser.role) && (
            <WeeklySchedule
              bookings={bookings}
              currentUser={currentUser}
              onAddBooking={handleAddBooking}
              lang={lang}
            />
          )}

          {page === "manage" && canAccessPage("manage", currentUser.role) && (
            <ManagePage
              bookings={bookings}
              currentUser={currentUser}
              onUpdate={handleUpdateBookingStatus}
              onDelete={handleDeleteBooking}
              lang={lang}
            />
          )}

          {page === "shelves" && canAccessPage("shelves", currentUser.role) && (
            <ShelvesPage
              shelves={shelves}
              logs={shelfLogs}
              devices={devicesView}
              role={currentUser.role}
              onSimulate={handleShelfSimulate}
              onCalibrate={handleShelfCalibrate}
              onScan={handleShelfScan}
              lang={lang}
            />
          )}

          {page === "camera" && canAccessPage("camera", currentUser.role) && (
            <CameraPage onRecordEntry={handleAddEntryLog} lang={lang} />
          )}

          {page === "devices" && canAccessPage("devices", currentUser.role) && (
            <DevicesPage
              devices={devicesView}
              lockers={deviceSlots}
              currentUser={currentUser}
              onAdd={handleAddDevice}
              onUpdate={handleUpdateDevice}
              onDelete={handleDeleteDevice}
              onBorrow={handleBorrowDevice}
              onReturn={handleReturnDevice}
              lang={lang}
            />
          )}

          {page === "reports" && canAccessPage("reports", currentUser.role) && (
            <ReportsPage
              bookings={bookings}
              lockerLogs={shelfLogs}
              entryLogs={entryLogs}
              lockers={shelves}
              devices={devicesView}
              lang={lang}
            />
          )}
        </div>

        <footer>
          {t.common.footerText}
        </footer>
      </main>

      {/* Bộ chuyển vai trò: chỉ tài khoản admin (đã xác thực) mới mở được */}
      {showAuthModal && isAdminAccount && (
        <AuthModal
          currentUser={currentUser}
          verifiedRole={verifiedRole}
          onSwitchRole={handleSwitchRole}
          onClose={() => setShowAuthModal(false)}
          lang={lang}
        />
      )}
    </div>
  );
}

// ==========================================
// COMPONENT: PAGE HEADING & REUSABLE CARDS
// ==========================================
function PageHeading({ eyebrow, title, description, action }) {
  return (
    <div className="page-heading">
      <div>
        <div className="eyebrow">{eyebrow}</div>
        <h1>{title}</h1>
        <p>{description}</p>
      </div>
      {action}
    </div>
  );
}

function Stat({ icon: Icon, label, value, hint, tone }) {
  return (
    <div className="stat-card">
      <div className={`stat-icon ${tone}`}><Icon size={20}/></div>
      <div className="stat-label">{label}</div>
      <div className="stat-value">{value}</div>
      <div className="stat-hint">{hint}</div>
    </div>
  );
}

// ==========================================
// PAGE: DASHBOARD
// ==========================================
function Dashboard({ bookings, pending, shelves, entryLogs, devices, backendOnline, currentUser, onNavigate, lang = "vi" }) {
  const t = translations[lang]?.dashboard || translations.vi.dashboard;
  const tc = translations[lang]?.common || translations.vi.common;
  const ts = translations[lang]?.shelves || translations.vi.shelves;
  const shortCount = shelves.filter((x) => !x.complete).length;
  const readyDevices = devices.filter(d => d.status === "Sẵn sàng" && !d.borrower).length;
  const role = currentUser?.role || "guest";

  return (
    <>
      <PageHeading
        eyebrow={t.eyebrow}
        title={t.title}
        description={t.desc}
        action={
          canAccessPage("booking", role) && (
            <button className="primary-btn" onClick={() => onNavigate("booking")}>
              <Plus size={17}/> {t.bookBtn}
            </button>
          )
        }
      />

      <div className="welcome-banner">
        <div>
          <div className="welcome-tag">{t.bannerTag}</div>
          <h2>
            {t.bannerTitle.split("\n").map((line, i) => (
              <React.Fragment key={i}>
                {line}
                {i === 0 && <br/>}
              </React.Fragment>
            ))}
          </h2>
          <p>{t.bannerDesc}</p>
        </div>
        <div className="banner-art">
          <div className="orbit orbit-one"/>
          <div className="orbit orbit-two"/>
          <Cpu size={76}/>
        </div>
      </div>

      <div className="section-title">{t.sectionTitle}</div>
      <div className="stats-grid">
        <Stat icon={CalendarDays} label={t.statTotalBookings} value={bookings.length} hint={t.statTotalBookingsHint} tone="blue"/>
        <Stat icon={Clock3} label={t.statPending} value={pending} hint={t.statPendingHint} tone="orange"/>
        <Stat icon={Archive} label={t.statOpenLockers} value={shortCount} hint={t.statOpenLockersHint} tone="green"/>
        <Stat icon={Package} label={t.statReadyDevices} value={readyDevices} hint={t.statReadyDevicesHint.replace("{total}", devices.length)} tone="purple"/>
      </div>

      <div className="dashboard-grid">
        <section className="panel">
          <div className="panel-head">
            <div>
              <h3>{t.lockersTitle}</h3>
              <p>{t.lockersDesc}</p>
            </div>
            {canAccessPage("shelves", role) && (
              <button className="text-btn" onClick={() => onNavigate("shelves")}>{t.viewAll}</button>
            )}
          </div>
          {shelves.map((x) => (
            <div className="status-line" key={x.id}>
              <div className="status-icon"><Archive size={17}/></div>
              <span><b>{translateLockerName(x.name, lang)}</b> ({translateLockerLocation(x.location, lang)})</span>
              <b style={{ color: x.complete ? "#168a4a" : "#c62828" }}>
                <i className={x.complete ? "is-on" : "is-bad"}/>
                {x.complete ? ts.statusFull : ts.statusShort}
              </b>
            </div>
          ))}
          <div className="info-callout">
            {t.lockersCallout}
          </div>
        </section>

        <section className="panel system-panel">
          <div className="panel-head">
            <div>
              <h3>{t.hardwareTitle}</h3>
              <p>{t.hardwareDesc}</p>
            </div>
            <ShieldCheck size={20} className="muted"/>
          </div>

          <div className="status-line">
            <div className="status-icon"><Cpu size={17}/></div>
            <span>{t.serverBackend}</span>
            <b><i className={backendOnline ? "is-on" : ""}/> {backendOnline ? t.serverOnline : t.serverOffline}</b>
          </div>
          <div className="status-line">
            <div className="status-icon"><Archive size={17}/></div>
            <span>{t.esp32Module}</span>
            <b><i className="is-on"/> {t.esp32Ready}</b>
          </div>
          <div className="status-line">
            <div className="status-icon"><Camera size={17}/></div>
            <span>{t.cameraAi}</span>
            <b><i className="is-on"/> {t.cameraReady}</b>
          </div>
          <div className="status-line">
            <div className="status-icon"><FileSpreadsheet size={17}/></div>
            <span>{t.csvExport}</span>
            <b><i className="is-on"/> {t.csvReady}</b>
          </div>

          {(canAccessPage("devices", role) || canAccessPage("camera", role)) && (
            <div style={{ marginTop: "18px", display: "flex", gap: "8px" }}>
              {canAccessPage("devices", role) && (
                <button className="secondary-btn" style={{ flex: 1 }} onClick={() => onNavigate("devices")}>
                  <Package size={15}/> {t.btnDevices}
                </button>
              )}
              {canAccessPage("camera", role) && (
                <button className="secondary-btn" style={{ flex: 1 }} onClick={() => onNavigate("camera")}>
                  <Camera size={15}/> {t.btnCamera}
                </button>
              )}
            </div>
          )}
        </section>
      </div>
    </>
  );
}

// ==========================================
// PAGE: MANAGE BOOKINGS
// ==========================================
function ManagePage({ bookings, currentUser, onUpdate, onDelete, lang = "vi" }) {
  const t = translations[lang]?.manage || translations.vi.manage;
  const tc = translations[lang]?.common || translations.vi.common;
  const ts = translations[lang]?.statuses || translations.vi.statuses;
  const [filterStatus, setFilterStatus] = useState("all");
  const [searchTerm, setSearchTerm] = useState("");

  const filtered = useMemo(() => {
    return bookings.filter(b => {
      const matchStatus = filterStatus === "all" || b.status === filterStatus;
      const matchSearch = !searchTerm ||
        b.name?.toLowerCase().includes(searchTerm.toLowerCase()) ||
        b.class_name?.toLowerCase().includes(searchTerm.toLowerCase()) ||
        b.purpose?.toLowerCase().includes(searchTerm.toLowerCase());
      return matchStatus && matchSearch;
    });
  }, [bookings, filterStatus, searchTerm]);

  return (
    <>
      <PageHeading
        eyebrow={t.eyebrow}
        title={t.title}
        description={t.desc}
        action={
          <a href="#" onClick={(e) => handleCsv(e, "bookings")} className="secondary-btn" style={{ textDecoration: "none" }}>
            <Download size={15}/> {tc.exportCsv}
          </a>
        }
      />

      <section className="panel">
        <div className="panel-head">
          <div>
            <h3>{t.listTitle.replace("{count}", filtered.length)}</h3>
            <p>{t.listDesc}</p>
          </div>
          <div className="filter-bar" style={{ margin: 0 }}>
            <input
              className="search-input"
              placeholder={t.searchPlaceholder}
              value={searchTerm}
              onChange={e => setSearchTerm(e.target.value)}
              style={{ width: "220px" }}
            />
            <select className="filter-select" value={filterStatus} onChange={e => setFilterStatus(e.target.value)}>
              <option value="all">{tc.allStatus}</option>
              <option value="Chờ duyệt">{ts["Chờ duyệt"] || "Chờ duyệt"}</option>
              <option value="Đã duyệt">{ts["Đã duyệt"] || "Đã duyệt"}</option>
              <option value="Từ chối">{ts["Từ chối"] || "Từ chối"}</option>
            </select>
          </div>
        </div>

        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>{t.colApplicant}</th>
                <th>{t.colDate}</th>
                <th>{t.colSessionPeriod}</th>
                <th>{t.colPurpose}</th>
                <th>{t.colStatus}</th>
                <th>{t.colActions}</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map(b => (
                <tr key={b.id}>
                  <td>
                    <b>{b.name}</b>
                    <small>{b.class_name}</small>
                    {b.email && <small>{b.email}{b.student_id ? ` · ${b.student_id}` : ""}</small>}
                  </td>
                  <td>{b.date}</td>
                  <td>
                    <b>{b.session === "morning" ? tc.morning : tc.afternoon}</b>
                    <small>{(b.periods || []).map(p => `${tc.periodPrefix} ${p}`).join(", ")}</small>
                  </td>
                  <td className="purpose-cell">{b.purpose}</td>
                  <td>
                    <span className={`status-pill ${b.status === "Đã duyệt" ? "approved" : b.status === "Từ chối" ? "rejected" : "pending"}`}>
                      {ts[b.status] || b.status}
                    </span>
                  </td>
                  <td>
                    <div className="action-group">
                      {currentUser.role === "admin" || currentUser.role === "manager" || currentUser.role === "teacher" ? (
                        <>
                          {b.status === "Chờ duyệt" ? (
                            <>
                              <button className="approve-btn" onClick={() => onUpdate(b.id, "Đã duyệt")}>{tc.approveBtn}</button>
                              <button className="reject-btn" onClick={() => onUpdate(b.id, "Từ chối")}>{tc.rejectBtn}</button>
                            </>
                          ) : (
                            <button className="reset-btn" onClick={() => onUpdate(b.id, "Chờ duyệt")}>{tc.resetBtn}</button>
                          )}
                          <button className="reset-btn" style={{ color: "#c62828" }} title={tc.deleteBtn} onClick={() => onDelete(b.id)}>
                            <Trash2 size={13}/>
                          </button>
                        </>
                      ) : (
                        <span style={{ fontSize: "9px", color: "#8a98a8" }}>{tc.viewOnly}</span>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
              {!filtered.length && (
                <tr>
                  <td colSpan={6} style={{ textAlign: "center", padding: "30px", color: "#8a98a8" }}>
                    {t.noMatch}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}

// ==========================================
// PAGE: CAMERA & AI DETECTION (WITH WEBCAM SUPPORT)
// ==========================================
function CameraPage({ onRecordEntry, lang = "vi" }) {
  const t = translations[lang]?.camera || translations.vi.camera;
  const [isWebcamActive, setIsWebcamActive] = useState(false);
  const [webcamError, setWebcamError] = useState("");
  const videoRef = useRef(null);
  const streamRef = useRef(null);

  async function startWebcam() {
    setWebcamError("");
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { width: { ideal: 640 }, height: { ideal: 480 } }
      });
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        videoRef.current.play();
      }
      streamRef.current = stream;
      setIsWebcamActive(true);
    } catch (err) {
      console.error("Webcam error:", err);
      setWebcamError(t.webcamError);
    }
  }

  function stopWebcam() {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach(track => track.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setIsWebcamActive(false);
  }

  useEffect(() => {
    return () => {
      if (streamRef.current) {
        streamRef.current.getTracks().forEach(track => track.stop());
      }
    };
  }, []);

  function captureSnapshot() {
    if (!videoRef.current) return;
    const canvas = document.createElement("canvas");
    canvas.width = videoRef.current.videoWidth || 640;
    canvas.height = videoRef.current.videoHeight || 480;
    const ctx = canvas.getContext("2d");
    ctx.drawImage(videoRef.current, 0, 0, canvas.width, canvas.height);
    const link = document.createElement("a");
    link.download = `STEM_Snapshot_${Date.now()}.png`;
    link.href = canvas.toDataURL("image/png");
    link.click();
  }

  return (
    <>
      <PageHeading
        eyebrow={t.eyebrow}
        title={t.title}
        description={t.desc}
      />

      <div className="camera-layout">
        <section className="panel camera-panel">
          <div className="panel-head">
            <div>
              <h3>{t.panelTitle}</h3>
              <p>{t.panelDesc}</p>
            </div>
            <span className={`status-pill ${isWebcamActive ? "approved" : "pending"}`}>
              {isWebcamActive ? t.liveStatus : t.offlineStatus}
            </span>
          </div>

          <div className="camera-active-container">
            {isWebcamActive ? (
              <>
                <video ref={videoRef} className="camera-video" autoPlay playsInline muted />
                <div className="ai-badge">{t.aiBadge}</div>
                {/* Simulated AI Detection Bounding Box */}
                <div className="ai-box" style={{ width: "35%", height: "65%", top: "18%", left: "32%" }}>
                  <div className="ai-tag">{t.personTag}</div>
                </div>
              </>
            ) : (
              <div className="camera-screen-inner">
                <div className="camera-cross"><Camera size={42}/></div>
                <b>{t.notActiveTitle}</b>
                <span>
                  {t.notActiveHint}
                </span>
              </div>
            )}
            <div className="camera-overlay">
              CAM 01 <span>{isWebcamActive ? t.camOnline : t.camOffline}</span>
            </div>
          </div>

          {webcamError && <div className="form-error" style={{ marginTop: "10px" }}>{webcamError}</div>}

          <div className="camera-controls">
            {!isWebcamActive ? (
              <button className="primary-btn" onClick={startWebcam}>
                <Play size={16}/> {t.startWebcam}
              </button>
            ) : (
              <>
                <button className="secondary-btn" onClick={stopWebcam}>
                  <Square size={16}/> {t.stopWebcam}
                </button>
                <button className="secondary-btn" onClick={captureSnapshot}>
                  <Camera size={16}/> {t.snapshot}
                </button>
              </>
            )}

            <div style={{ marginLeft: "auto", display: "flex", gap: "6px", alignItems: "center" }}>
              <span style={{ fontSize: "10px", color: "#667788" }}>{t.aiSimLabel}</span>
              <button
                className="secondary-btn"
                style={{ background: "#e5f7ef", color: "#168e7e" }}
                onClick={() => onRecordEntry("in", t.inEventLabel, 1)}
              >
                <ArrowDownToLine size={14}/> {t.recordInBtn}
              </button>
              <button
                className="secondary-btn"
                style={{ background: "#fff3e2", color: "#d58a2f" }}
                onClick={() => onRecordEntry("out", t.outEventLabel, 1)}
              >
                <ArrowUpFromLine size={14}/> {t.recordOutBtn}
              </button>
            </div>
          </div>
        </section>

        <aside className="panel tips-panel">
          <div className="tips-icon"><ShieldCheck/></div>
          <h3>{t.tipsTitle}</h3>
          <ol>
            <li>{t.tip1}</li>
            <li>{t.tip2}</li>
            <li>{t.tip3}</li>
            <li>{t.tip4}</li>
            <li>{t.tip5}</li>
          </ol>
          <div className="code-box">
            # Python OpenCV Webhook snippet:<br/>
            import requests<br/>
            requests.post("http://localhost:5000/api/entry-logs", json=&#123;<br/>
            &nbsp;&nbsp;"direction": "in",<br/>
            &nbsp;&nbsp;"label": "{t.inEventLabel}",<br/>
            &nbsp;&nbsp;"count": 1<br/>
            &#125;)
          </div>
        </aside>
      </div>
    </>
  );
}

// ==========================================
// PAGE: DEVICES MANAGEMENT (CRUD + HIERARCHICAL BORROW/RETURN)
// ==========================================
function formatDateTime(isoStr, lang = "vi") {
  if (!isoStr) return "-";
  try {
    const d = new Date(isoStr);
    if (isNaN(d.getTime())) return isoStr;
    const locale = lang === "en" ? "en-GB" : "vi-VN";
    const date = d.toLocaleDateString(locale, { day: "2-digit", month: "2-digit", year: "numeric" });
    const time = d.toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" });
    return `${time} ${date}`;
  } catch (e) {
    return isoStr;
  }
}

function getLocalIsoString(date = new Date()) {
  const pad = (n) => String(n).padStart(2, "0");
  const y = date.getFullYear();
  const m = pad(date.getMonth() + 1);
  const d = pad(date.getDate());
  const hh = pad(date.getHours());
  const mm = pad(date.getMinutes());
  return `${y}-${m}-${d}T${hh}:${mm}`;
}

function DevicesPage({ devices, lockers, currentUser, onAdd, onUpdate, onDelete, onBorrow, onReturn, lang = "vi" }) {
  const t = translations[lang]?.devices || translations.vi.devices;
  const tc = translations[lang]?.common || translations.vi.common;
  const tcat = translations[lang]?.categories || translations.vi.categories;
  const ts = translations[lang]?.statuses || translations.vi.statuses;
  const isEn = lang === "en";

  const [activeTab, setActiveTab] = useState("inventory"); // "inventory" | "history"
  const [searchTerm, setSearchTerm] = useState("");
  const [categoryFilter, setCategoryFilter] = useState("all");
  const [typeFilter, setTypeFilter] = useState("all"); // "all" | "main" | "standalone"
  const [statusFilter, setStatusFilter] = useState("all"); // "all" | "ready" | "borrowed" | "overdue"
  const [expandedKits, setExpandedKits] = useState(new Set());
  const [showAddModal, setShowAddModal] = useState(false);
  const [editingDevice, setEditingDevice] = useState(null);
  const [borrowingDevice, setBorrowingDevice] = useState(null);
  const [returningDevice, setReturningDevice] = useState(null);

  // Safety fallback: ensure all 184 equipment items are always present
  const safeDevices = useMemo(() => {
    return (devices && Array.isArray(devices) && devices.length >= 30) ? devices : INITIAL_EQUIPMENT_DATA;
  }, [devices]);

  // Group sub-components by parentCode
  const subItemsByParent = useMemo(() => {
    const map = {};
    for (const d of safeDevices) {
      if (d.type === "sub" && d.parentCode) {
        if (!map[d.parentCode]) map[d.parentCode] = [];
        map[d.parentCode].push(d);
      }
    }
    return map;
  }, [safeDevices]);

  // Aggregate all borrow history records across devices
  const allBorrowHistory = useMemo(() => {
    const records = [];
    for (const d of safeDevices) {
      if (d.borrowHistory && d.borrowHistory.length > 0) {
        for (const h of d.borrowHistory) {
          records.push({
            ...h,
            deviceCode: h.deviceCode || d.code,
            deviceName: h.deviceName || d.name,
            deviceNameEn: h.deviceNameEn || d.nameEn,
            locker_id: h.locker_id || d.locker_id,
            unit: h.unit || d.unit,
            unitEn: h.unitEn || d.unitEn
          });
        }
      }
    }
    // Sort newest borrow time first
    return records.sort((a, b) => new Date(b.borrowTime || 0) - new Date(a.borrowTime || 0));
  }, [safeDevices]);

  const historyMetrics = useMemo(() => {
    const total = allBorrowHistory.length;
    const active = allBorrowHistory.filter(h => h.status === "Đang mượn").length;
    const onTime = allBorrowHistory.filter(h => h.status === "Đã hoàn trả" || h.returnStatus === "Đúng hạn").length;
    const overdue = allBorrowHistory.filter(h => {
      if (h.status === "Quá hạn" || h.returnStatus === "Trễ hạn") return true;
      if (h.status === "Đang mượn" && h.expectedReturnTime && new Date() > new Date(h.expectedReturnTime)) return true;
      return false;
    }).length;
    return { total, active, onTime, overdue };
  }, [allBorrowHistory]);

  const categories = useMemo(() => {
    const set = new Set(safeDevices.map(d => d.category).filter(Boolean));
    return Array.from(set);
  }, [safeDevices]);

  const toggleKit = (code) => {
    setExpandedKits(prev => {
      const next = new Set(prev);
      if (next.has(code)) next.delete(code);
      else next.add(code);
      return next;
    });
  };

  // Top level items: only main kits and standalone items
  const filteredTopLevel = useMemo(() => {
    return safeDevices.filter(d => {
      // Must be top-level (not a sub-component)
      if (d.type === "sub") return false;

      // Type filter
      if (typeFilter !== "all" && d.type !== typeFilter) return false;

      // Category filter
      if (categoryFilter !== "all" && d.category !== categoryFilter) return false;

      // Check overdue state
      const isOverdue = Boolean(d.borrower && d.expectedReturnTime && new Date() > new Date(d.expectedReturnTime));

      // Status filter
      if (statusFilter === "ready" && (d.available <= 0 || d.borrower)) return false;
      if (statusFilter === "borrowed" && !d.borrower) return false;
      if (statusFilter === "overdue" && !isOverdue) return false;

      // Search match (checks self and any of its sub-components!)
      if (searchTerm.trim()) {
        const q = searchTerm.toLowerCase();
        const matchSelf =
          (d.name && d.name.toLowerCase().includes(q)) ||
          (d.nameEn && d.nameEn.toLowerCase().includes(q)) ||
          (d.code && d.code.toLowerCase().includes(q)) ||
          (d.locker_id && d.locker_id.toLowerCase().includes(q)) ||
          (d.borrower && d.borrower.toLowerCase().includes(q));

        if (matchSelf) return true;

        // Check if any sub-item matches
        const subs = subItemsByParent[d.code] || [];
        const matchSub = subs.some(sub =>
          (sub.name && sub.name.toLowerCase().includes(q)) ||
          (sub.nameEn && sub.nameEn.toLowerCase().includes(q)) ||
          (sub.code && sub.code.toLowerCase().includes(q))
        );

        if (matchSub) {
          // Auto-expand this kit so user immediately sees matched sub-items
          return true;
        }

        return false;
      }

      return true;
    });
  }, [safeDevices, categoryFilter, typeFilter, statusFilter, searchTerm, subItemsByParent]);

  // If search term matches a sub-item, make sure its parent kit is expanded
  useEffect(() => {
    if (searchTerm.trim()) {
      const q = searchTerm.toLowerCase();
      const toExpand = new Set(expandedKits);
      let changed = false;
      for (const d of safeDevices) {
        if (d.type === "main") {
          const subs = subItemsByParent[d.code] || [];
          if (subs.some(s =>
            s.name?.toLowerCase().includes(q) ||
            s.nameEn?.toLowerCase().includes(q) ||
            s.code?.toLowerCase().includes(q)
          )) {
            if (!toExpand.has(d.code)) {
              toExpand.add(d.code);
              changed = true;
            }
          }
        }
      }
      if (changed) setExpandedKits(toExpand);
    }
  }, [searchTerm, safeDevices, subItemsByParent]);

  const activeBorrowedCount = safeDevices.filter(d => d.borrower).length;

  return (
    <>
      <PageHeading
        eyebrow={t.eyebrow}
        title={t.title}
        description={t.desc}
        action={
          <div style={{ display: "flex", gap: "8px" }}>
            {currentUser.role !== "student" && (
              <a href="#" onClick={(e) => handleCsv(e, "devices")} className="secondary-btn" style={{ textDecoration: "none" }}>
                <Download size={15}/> {tc.exportCsv}
              </a>
            )}
            {(currentUser.role === "admin" || currentUser.role === "manager" || currentUser.role === "teacher") && (
              <button className="primary-btn" onClick={() => setShowAddModal(true)}>
                <Plus size={16}/> {t.addBtn}
              </button>
            )}
          </div>
        }
      />

      <section className="panel">
        {/* Navigation Tabs: Inventory vs Borrowing History */}
        <div className="tab-group">
          <button
            className={`tab-btn ${activeTab === "inventory" ? "active" : ""}`}
            onClick={() => setActiveTab("inventory")}
          >
            <Layers size={14}/>
            {t.tabInventory}
            <span className="tab-badge">{filteredTopLevel.length}</span>
          </button>
          <button
            className={`tab-btn ${activeTab === "history" ? "active" : ""}`}
            onClick={() => setActiveTab("history")}
          >
            <History size={14}/>
            {t.tabBorrowHistory}
            {activeBorrowedCount > 0 && (
              <span className="tab-badge" style={{ background: "#fef3c7", color: "#b45309" }}>
                {activeBorrowedCount} {isEn ? "active" : "đang mượn"}
              </span>
            )}
          </button>
        </div>

        {activeTab === "inventory" ? (
          <>
            <div className="panel-head" style={{ marginBottom: "14px" }}>
              <div>
                <h3>{t.panelTitle.replace("{count}", filteredTopLevel.length)}</h3>
                <p>{t.panelDesc}</p>
              </div>
              <div className="filter-bar" style={{ margin: 0 }}>
                <input
                  className="search-input"
                  placeholder={t.searchPlaceholder}
                  value={searchTerm}
                  onChange={e => setSearchTerm(e.target.value)}
                  style={{ width: "230px" }}
                />
                <select className="filter-select" value={categoryFilter} onChange={e => setCategoryFilter(e.target.value)}>
                  <option value="all">{tc.allCategories}</option>
                  {categories.map(c => <option key={c} value={c}>{tcat[c] || c}</option>)}
                </select>
                <select className="filter-select" value={typeFilter} onChange={e => setTypeFilter(e.target.value)}>
                  <option value="all">{t.filterAllTypes}</option>
                  <option value="main">{t.filterMainKits}</option>
                  <option value="standalone">{t.filterStandalone}</option>
                </select>
                <select className="filter-select" value={statusFilter} onChange={e => setStatusFilter(e.target.value)}>
                  <option value="all">{t.filterAllStatus}</option>
                  <option value="ready">{t.filterReady}</option>
                  <option value="borrowed">{t.filterBorrowed}</option>
                  <option value="overdue">{t.filterOverdue}</option>
                </select>
              </div>
            </div>

            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th style={{ width: "100px" }}>{t.colCode}</th>
                    <th style={{ minWidth: "240px" }}>{t.colName}</th>
                    <th>{t.colType}</th>
                    <th>{t.colCategory}</th>
                    <th>{t.colLocker}</th>
                    <th>{t.colAvailable}</th>
                    <th>{t.colStatus}</th>
                    <th style={{ minWidth: "160px" }}>{t.colBorrowInfo}</th>
                    <th style={{ textAlign: "right" }}>{t.colActions}</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredTopLevel.map(d => {
                    const subItems = subItemsByParent[d.code] || [];
                    const isExpanded = expandedKits.has(d.code);
                    const isOverdue = Boolean(d.borrower && d.expectedReturnTime && new Date() > new Date(d.expectedReturnTime));
                    const displayName = isEn ? (d.nameEn || d.name) : d.name;
                    const displayUnit = isEn ? (d.unitEn || d.unit) : d.unit;

                    return (
                      <React.Fragment key={d.id}>
                        <tr style={{ background: isExpanded ? "#f8fafc" : "transparent" }}>
                          {/* Mã TB & Expand button if kit */}
                          <td>
                            <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
                              {d.type === "main" && (
                                <button
                                  className={`expand-btn ${isExpanded ? "expanded" : ""}`}
                                  onClick={() => toggleKit(d.code)}
                                  style={{ padding: "3px 6px", fontSize: "9px" }}
                                  title={isExpanded ? t.hideSubItems : t.viewSubItems.replace("{count}", subItems.length)}
                                >
                                  {isExpanded ? <ChevronUp size={12}/> : <ChevronDown size={12}/>}
                                </button>
                              )}
                              <span className={`code-pill ${d.type}`}>
                                {d.code}
                              </span>
                            </div>
                          </td>

                          {/* Tên thiết bị */}
                          <td>
                            <div style={{ display: "flex", flexDirection: "column", gap: "3px" }}>
                              <b style={{ color: "#1e293b", fontSize: "11px", whiteSpace: "normal" }}>
                                {displayName}
                              </b>
                              {d.type === "main" && (
                                <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
                                  <span style={{ fontSize: "9px", color: "#168e7e", fontWeight: "600" }}>
                                    ↳ {subItems.length} {t.subComponentBadge.toLowerCase()}
                                  </span>
                                  {!isExpanded && (
                                    <button
                                      className="text-btn"
                                      onClick={() => toggleKit(d.code)}
                                      style={{ fontSize: "9px", padding: 0 }}
                                    >
                                      ({t.viewSubItems.replace("{count}", subItems.length)})
                                    </button>
                                  )}
                                </div>
                              )}
                              {d.description && d.type !== "main" && (
                                <small style={{ color: "#94a3b8" }}>{translateDeviceDesc(d.description, lang)}</small>
                              )}
                            </div>
                          </td>

                          {/* Phân loại */}
                          <td>
                            <span className={`type-pill ${d.type}`}>
                              {d.type === "main" ? t.mainKitBadge : t.standaloneBadge}
                            </span>
                          </td>

                          {/* Danh mục */}
                          <td>
                            <span style={{ fontSize: "10px", color: "#475569" }}>
                              {tcat[d.category] || (isEn ? d.categoryEn : d.category)}
                            </span>
                          </td>

                          {/* Vị trí Hộc tủ */}
                          <td>
                            <span className="table-chip">{d.locker_id || t.unassigned}</span>
                          </td>

                          {/* Khả dụng / Tổng */}
                          <td>
                            <b style={{ color: d.available > 0 ? "#168e7e" : "#e11d48", fontSize: "11px" }}>
                              {d.available != null ? d.available : d.quantity}
                            </b>
                            <span style={{ color: "#64748b", fontSize: "10px" }}> / {d.quantity} {displayUnit}</span>
                          </td>

                          {/* Tình trạng */}
                          <td>
                            {d.borrower ? (
                              isOverdue ? (
                                <span className="status-pill rejected" style={{ display: "inline-flex", alignItems: "center", gap: "3px" }}>
                                  <Clock3 size={10}/> {t.overdueBadge}
                                </span>
                              ) : (
                                <span className="status-pill pending">
                                  {ts["Đang mượn"] || "Đang mượn"}
                                </span>
                              )
                            ) : (
                              <span className="status-pill approved">
                                {ts["Sẵn sàng"] || "Sẵn sàng"}
                              </span>
                            )}
                          </td>

                          {/* Thông tin mượn & Hạn trả */}
                          <td>
                            {d.borrower ? (
                              <div style={{ display: "flex", flexDirection: "column", gap: "2px" }}>
                                <div>
                                  <b style={{ color: "#0f172a" }}>{d.borrower}</b>
                                  {d.borrowerClass && <small style={{ color: "#475569", marginLeft: "4px" }}>({d.borrowerClass})</small>}
                                </div>
                                <div className="time-tag">
                                  <span>{t.borrowDateLabel}</span>
                                  <b>{formatDateTime(d.borrowTime, lang)}</b>
                                </div>
                                <div className="time-tag">
                                  <span>{t.dueTimeLabel}</span>
                                  <b style={{ color: isOverdue ? "#b91c1c" : "#334155" }}>{formatDateTime(d.expectedReturnTime, lang)}</b>
                                  {isOverdue && <span className="overdue-tag">{t.overdueBadge}</span>}
                                </div>
                              </div>
                            ) : (
                              <span style={{ color: "#94a3b8", fontSize: "9.5px" }}>{t.inStock}</span>
                            )}
                          </td>

                          {/* Thao tác */}
                          <td>
                            <div className="action-group" style={{ justifyContent: "flex-end" }}>
                              {(d.available == null || d.available > 0) && (
                                <button className="approve-btn" onClick={() => setBorrowingDevice(d)}>
                                  <ArrowUpFromLine size={12}/> {t.borrowBtn}
                                </button>
                              )}
                              {d.borrower && (
                                <button
                                  className="reset-btn"
                                  onClick={() => setReturningDevice(d)}
                                  style={{ background: "#fef3c7", color: "#b45309" }}
                                >
                                  <ArrowDownToLine size={12}/> {t.returnBtn}
                                </button>
                              )}
                              {d.type === "main" && (
                                <button
                                  className={`expand-btn ${isExpanded ? "expanded" : ""}`}
                                  onClick={() => toggleKit(d.code)}
                                  style={{ fontSize: "9px" }}
                                >
                                  {isExpanded ? t.hideSubItems : t.viewSubItems.replace("{count}", subItems.length)}
                                </button>
                              )}
                              {(currentUser.role === "admin" || currentUser.role === "manager" || currentUser.role === "teacher") && (
                                <button className="reset-btn" onClick={() => setEditingDevice(d)} title={t.editTooltip}>
                                  <Edit size={12}/>
                                </button>
                              )}
                              {currentUser.role === "admin" && (
                                <button className="reset-btn" style={{ color: "#c62828" }} onClick={() => onDelete(d.id)} title={t.deleteTooltip}>
                                  <Trash2 size={12}/>
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>

                        {/* ACCORDION NESTED DRAWER: SUB-COMPONENTS TABLE */}
                        {isExpanded && (
                          <tr className="sub-accordion-row">
                            <td colSpan={9} style={{ padding: 0 }}>
                              <div className="sub-accordion-container">
                                <div className="sub-header">
                                  <span>
                                    ↳ {t.subComponentsOf.replace("{code}", d.code).replace("{name}", displayName)}
                                  </span>
                                  <span style={{ fontSize: "10px", color: "#64748b", fontWeight: "normal" }}>
                                    {subItems.length} {t.subComponentBadge.toLowerCase()}
                                  </span>
                                </div>
                                <table className="sub-table">
                                  <thead>
                                    <tr>
                                      <th style={{ width: "90px" }}>{t.colCode}</th>
                                      <th>{t.colName}</th>
                                      <th>{tc.quantity || "Số lượng"}</th>
                                      <th>{t.colLocker}</th>
                                      <th>{t.colStatus}</th>
                                      <th>{t.colBorrowInfo}</th>
                                      <th style={{ textAlign: "right" }}>{t.colActions}</th>
                                    </tr>
                                  </thead>
                                  <tbody>
                                    {subItems.map(sub => {
                                      const subDisplayName = isEn ? (sub.nameEn || sub.name) : sub.name;
                                      const subUnit = isEn ? (sub.unitEn || sub.unit) : sub.unit;
                                      const subOverdue = Boolean(sub.borrower && sub.expectedReturnTime && new Date() > new Date(sub.expectedReturnTime));

                                      return (
                                        <tr key={sub.id}>
                                          <td>
                                            <span className="code-pill sub">{sub.code}</span>
                                          </td>
                                          <td>
                                            <b style={{ color: "#334155" }}>{subDisplayName}</b>
                                          </td>
                                          <td>
                                            <b>{sub.available != null ? sub.available : sub.quantity}</b> / {sub.quantity} {subUnit}
                                          </td>
                                          <td>
                                            <span className="table-chip">{sub.locker_id || d.locker_id}</span>
                                          </td>
                                          <td>
                                            {sub.borrower ? (
                                              subOverdue ? (
                                                <span className="status-pill rejected" style={{ fontSize: "8.5px" }}>
                                                  {t.overdueBadge}
                                                </span>
                                              ) : (
                                                <span className="status-pill pending" style={{ fontSize: "8.5px" }}>
                                                  {ts["Đang mượn"] || "Đang mượn"}
                                                </span>
                                              )
                                            ) : (
                                              <span className="status-pill approved" style={{ fontSize: "8.5px" }}>
                                                {ts["Sẵn sàng"] || "Sẵn sàng"}
                                              </span>
                                            )}
                                          </td>
                                          <td>
                                            {sub.borrower ? (
                                              <div style={{ fontSize: "9px" }}>
                                                <b>{sub.borrower}</b>
                                                <div>{t.dueTimeLabel} {formatDateTime(sub.expectedReturnTime, lang)}</div>
                                              </div>
                                            ) : (
                                              <span style={{ color: "#94a3b8", fontSize: "9px" }}>{t.inStock}</span>
                                            )}
                                          </td>
                                          <td>
                                            <div className="action-group" style={{ justifyContent: "flex-end" }}>
                                              {(sub.available == null || sub.available > 0) ? (
                                                <button
                                                  className="approve-btn"
                                                  onClick={() => setBorrowingDevice(sub)}
                                                  style={{ padding: "4px 7px", fontSize: "8.5px" }}
                                                >
                                                  <ArrowUpFromLine size={10}/> {t.borrowBtn}
                                                </button>
                                              ) : (
                                                <button
                                                  className="reset-btn"
                                                  onClick={() => setReturningDevice(sub)}
                                                  style={{ padding: "4px 7px", fontSize: "8.5px", background: "#fef3c7", color: "#b45309" }}
                                                >
                                                  <ArrowDownToLine size={10}/> {t.returnBtn}
                                                </button>
                                              )}
                                            </div>
                                          </td>
                                        </tr>
                                      );
                                    })}
                                    {!subItems.length && (
                                      <tr>
                                        <td colSpan={7} style={{ textAlign: "center", color: "#94a3b8", padding: "12px" }}>
                                          {t.noSubItems}
                                        </td>
                                      </tr>
                                    )}
                                  </tbody>
                                </table>
                              </div>
                            </td>
                          </tr>
                        )}
                      </React.Fragment>
                    );
                  })}
                  {!filteredTopLevel.length && (
                    <tr>
                      <td colSpan={9} style={{ textAlign: "center", padding: "40px 20px", color: "#8a98a8" }}>
                        {t.noMatch}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </>
        ) : (
          /* TAB 2: BORROWING & RETURN HISTORY */
          <div>
            <div className="panel-head">
              <div>
                <h3>{t.historyTitle.replace("{count}", allBorrowHistory.length)}</h3>
                <p>{t.historyDesc}</p>
              </div>
            </div>

            {/* History summary metrics */}
            <div className="history-summary-grid">
              <div className="history-card">
                <div className="history-card-label">{isEn ? "Total Loan Transactions" : "Tổng lượt mượn trả"}</div>
                <div className="history-card-val">{historyMetrics.total}</div>
              </div>
              <div className="history-card">
                <div className="history-card-label" style={{ color: "#b45309" }}>{isEn ? "Currently On Loan" : "Đang mượn sử dụng"}</div>
                <div className="history-card-val" style={{ color: "#d97706" }}>{historyMetrics.active}</div>
              </div>
              <div className="history-card">
                <div className="history-card-label" style={{ color: "#15803d" }}>{isEn ? "Returned On Time" : "Hoàn trả đúng hạn"}</div>
                <div className="history-card-val" style={{ color: "#16a34a" }}>{historyMetrics.onTime}</div>
              </div>
              <div className="history-card">
                <div className="history-card-label" style={{ color: "#b91c1c" }}>{isEn ? "Overdue / Late" : "Quá hạn / Trễ hạn"}</div>
                <div className="history-card-val" style={{ color: "#dc2626" }}>{historyMetrics.overdue}</div>
              </div>
            </div>

            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>{t.colCode}</th>
                    <th>{t.colName}</th>
                    <th>{isEn ? "Borrower / Class" : "Người mượn & Đơn vị"}</th>
                    <th>{t.colQty}</th>
                    <th>{t.borrowDateLabel}</th>
                    <th>{t.dueTimeLabel}</th>
                    <th>{t.actualReturnLabel}</th>
                    <th>{t.colStatus}</th>
                  </tr>
                </thead>
                <tbody>
                  {allBorrowHistory.map(h => {
                    const devName = isEn ? (h.deviceNameEn || h.deviceName) : h.deviceName;
                    const devUnit = isEn ? (h.unitEn || h.unit) : h.unit;
                    const isLate = h.status === "Quá hạn" || h.returnStatus === "Trễ hạn" ||
                      (h.status === "Đang mượn" && h.expectedReturnTime && new Date() > new Date(h.expectedReturnTime));

                    return (
                      <tr key={h.id}>
                        <td>
                          <span className="code-pill">{h.deviceCode}</span>
                        </td>
                        <td>
                          <b style={{ color: "#1e293b" }}>{devName}</b>
                          {h.notes && <small style={{ color: "#64748b" }}>{h.notes}</small>}
                        </td>
                        <td>
                          <b>{h.borrower}</b>
                          {h.borrowerClass && <small style={{ color: "#475569" }}>{h.borrowerClass}</small>}
                          {h.borrowerPhone && <small style={{ color: "#94a3b8" }}>{tc.phonePrefix} {h.borrowerPhone}</small>}
                        </td>
                        <td>
                          <b>{h.quantity}</b> {devUnit}
                        </td>
                        <td>
                          <span style={{ fontSize: "10px", color: "#334155" }}>{formatDateTime(h.borrowTime, lang)}</span>
                        </td>
                        <td>
                          <span style={{ fontSize: "10px", color: isLate ? "#b91c1c" : "#334155", fontWeight: isLate ? "700" : "500" }}>
                            {formatDateTime(h.expectedReturnTime, lang)}
                          </span>
                        </td>
                        <td>
                          <span style={{ fontSize: "10px", color: "#168e7e" }}>
                            {h.actualReturnTime ? formatDateTime(h.actualReturnTime, lang) : (isEn ? "Not returned yet" : "Chưa hoàn trả")}
                          </span>
                        </td>
                        <td>
                          {h.status === "Đang mượn" ? (
                            isLate ? (
                              <span className="overdue-tag">
                                <Clock3 size={10}/> {t.overdueBadge}
                              </span>
                            ) : (
                              <span className="status-pill pending">
                                {ts["Đang mượn"] || "Đang mượn"}
                              </span>
                            )
                          ) : (
                            <span className="ontime-tag">
                              {h.returnStatus === "Trễ hạn" ? (isEn ? "Returned Late" : "Trả trễ") : (isEn ? "Returned On Time" : "Đã trả đúng hạn")}
                            </span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                  {!allBorrowHistory.length && (
                    <tr>
                      <td colSpan={8} style={{ textAlign: "center", padding: "40px", color: "#94a3b8" }}>
                        {t.noHistory}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </section>

      {/* Modal Thêm thiết bị */}
      {showAddModal && (
        <DeviceFormModal
          title={t.addModalTitle}
          lockers={lockers}
          onSave={async (data) => {
            const ok = await onAdd(data);
            if (ok) setShowAddModal(false);
          }}
          onClose={() => setShowAddModal(false)}
          lang={lang}
        />
      )}

      {/* Modal Sửa thiết bị */}
      {editingDevice && (
        <DeviceFormModal
          title={t.editModalTitle}
          initialData={editingDevice}
          lockers={lockers}
          onSave={async (data) => {
            const ok = await onUpdate(editingDevice.id, data);
            if (ok) setEditingDevice(null);
          }}
          onClose={() => setEditingDevice(null)}
          lang={lang}
        />
      )}

      {/* Modal Mượn thiết bị có chọn mốc thời gian */}
      {borrowingDevice && (
        <BorrowModal
          device={borrowingDevice}
          currentUser={currentUser}
          onConfirm={async (borrowData) => {
            const ok = await onBorrow(borrowingDevice.id, borrowData);
            if (ok) setBorrowingDevice(null);
          }}
          onClose={() => setBorrowingDevice(null)}
          lang={lang}
        />
      )}

      {/* Modal Trả thiết bị có ghi nhận thời gian trả thực tế */}
      {returningDevice && (
        <ReturnModal
          device={returningDevice}
          onConfirm={async (returnData) => {
            const ok = await onReturn(returningDevice.id, returnData);
            if (ok) setReturningDevice(null);
          }}
          onClose={() => setReturningDevice(null)}
          lang={lang}
        />
      )}
    </>
  );
}

function DeviceFormModal({ title, initialData = {}, lockers, onSave, onClose, lang = "vi" }) {
  const t = translations[lang]?.devices || translations.vi.devices;
  const tc = translations[lang]?.common || translations.vi.common;
  const tcat = translations[lang]?.categories || translations.vi.categories;

  const [formData, setFormData] = useState({
    code: initialData.code || "",
    name: initialData.name || "",
    category: initialData.category || "Chế tạo & In 3D",
    locker_id: initialData.locker_id || "L01",
    quantity: initialData.quantity || 1,
    unit: initialData.unit || "Cái",
    type: initialData.type || "standalone",
    description: initialData.description || ""
  });

  const change = e => setFormData({ ...formData, [e.target.name]: e.target.value });

  function submit(e) {
    e.preventDefault();
    onSave(formData);
  }

  const categoryList = [
    "CNTT & Máy tính",
    "Bảo hộ & An toàn",
    "Chế tạo & In 3D",
    "STEM Khoa học",
    "Điện tử & Vi mạch",
    "AI & IoT Thông minh",
    "Mô hình Năng lượng & Smart Home",
    "Robotics VEX & KCbot",
    "Đào tạo & Dịch vụ",
    "Thiết bị chế tạo",
    "Bộ kít lập trình",
    "Thiết bị điện tử"
  ];

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal-card" onClick={e => e.stopPropagation()} style={{ maxWidth: "560px" }}>
        <div className="modal-header">
          <h3>{title}</h3>
          <button className="modal-close" onClick={onClose}><X size={18}/></button>
        </div>
        <form onSubmit={submit}>
          <div className="form-grid" style={{ marginTop: 0 }}>
            <label>
              {t.nameLabel}
              <input name="name" value={formData.name} onChange={change} placeholder={t.namePlaceholder} required/>
            </label>
            <label>
              {t.codeLabel}
              <input name="code" value={formData.code} onChange={change} placeholder={t.codePlaceholder}/>
            </label>
            <label>
              {t.categoryLabel}
              <select name="category" value={formData.category} onChange={change}>
                {categoryList.map(c => (
                  <option key={c} value={c}>{tcat[c] || c}</option>
                ))}
              </select>
            </label>
            <label>
              {t.lockerLabel}
              <select name="locker_id" value={formData.locker_id} onChange={change}>
                {lockers.map(l => (
                  <option key={l.id} value={l.id}>{l.id} - {translateLockerName(l.shelfName, lang)}</option>
                ))}
                <option value="Kho">{tc.lockerStorage}</option>
              </select>
            </label>
            <label>
              {t.quantityLabel}
              <input type="number" min="1" name="quantity" value={formData.quantity} onChange={change} required/>
            </label>
            <label>
              {tc.unit}
              <input name="unit" value={formData.unit} onChange={change} placeholder={t.unitPlaceholder}/>
            </label>
            <label style={{ gridColumn: "1 / -1" }}>
              {t.descLabel}
              <input name="description" value={formData.description} onChange={change} placeholder={t.descPlaceholder}/>
            </label>
          </div>
          <div className="form-actions">
            <button type="button" className="secondary-btn" onClick={onClose}>{tc.cancel}</button>
            <button type="submit" className="primary-btn">{t.saveDeviceBtn}</button>
          </div>
        </form>
      </div>
    </div>
  );
}

function BorrowModal({ device, currentUser, onConfirm, onClose, lang = "vi" }) {
  const t = translations[lang]?.devices || translations.vi.devices;
  const tc = translations[lang]?.common || translations.vi.common;
  const isEn = lang === "en";

  // Pre-fill borrow time (now) and expected return time (+2 hours)
  const now = new Date();
  const later = new Date(now.getTime() + 2 * 60 * 60 * 1000);

  const [formData, setFormData] = useState({
    borrower: currentUser.name || "",
    borrowerClass: currentUser.department || "",
    borrowerPhone: "",
    quantity: 1,
    borrowTime: getLocalIsoString(now),
    expectedReturnTime: getLocalIsoString(later),
    notes: ""
  });

  const availableMax = device.available != null ? device.available : device.quantity;
  const displayName = isEn ? (device.nameEn || device.name) : device.name;
  const displayUnit = isEn ? (device.unitEn || device.unit) : device.unit;

  function submit(e) {
    e.preventDefault();
    if (!formData.borrower.trim()) return;
    onConfirm(formData);
  }

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal-card" onClick={e => e.stopPropagation()} style={{ maxWidth: "560px" }}>
        <div className="modal-header">
          <div>
            <h3 style={{ margin: 0 }}>{t.borrowModalTitle.replace("{name}", displayName)}</h3>
            <span className="code-pill" style={{ marginTop: "4px" }}>{tc.codePrefix} {device.code}</span>
          </div>
          <button className="modal-close" onClick={onClose}><X size={18}/></button>
        </div>

        <form onSubmit={submit}>
          <div style={{ background: "#f0fdf9", border: "1px solid #ccfbf1", borderRadius: "8px", padding: "10px 14px", marginBottom: "16px", fontSize: "11px", color: "#0f766e" }}>
            <span dangerouslySetInnerHTML={{
              __html: t.borrowLocation
                .replace("{locker}", device.locker_id || "L01")
                .replace("{available}", availableMax)
                .replace("{unit}", displayUnit)
            }} />
          </div>

          <div className="form-grid" style={{ marginTop: 0 }}>
            <label>
              {t.borrowerLabel}
              <input
                value={formData.borrower}
                onChange={e => setFormData({ ...formData, borrower: e.target.value })}
                placeholder={t.borrowerPlaceholder}
                required
              />
            </label>

            <label>
              {t.classLabel}
              <input
                value={formData.borrowerClass}
                onChange={e => setFormData({ ...formData, borrowerClass: e.target.value })}
                placeholder={t.classPlaceholder}
                required
              />
            </label>

            <label>
              {t.phoneLabel}
              <input
                value={formData.borrowerPhone}
                onChange={e => setFormData({ ...formData, borrowerPhone: e.target.value })}
                placeholder={t.phonePlaceholder}
              />
            </label>

            <label>
              {t.borrowQtyLabel} (Max: {availableMax} {displayUnit})
              <input
                type="number"
                min="1"
                max={availableMax}
                value={formData.quantity}
                onChange={e => setFormData({ ...formData, quantity: Math.min(availableMax, Math.max(1, Number(e.target.value) || 1)) })}
                required
              />
            </label>

            <label>
              {t.borrowTimeInput}
              <input
                type="datetime-local"
                value={formData.borrowTime}
                onChange={e => setFormData({ ...formData, borrowTime: e.target.value })}
                required
              />
            </label>

            <label>
              {t.expectedReturnTimeInput}
              <input
                type="datetime-local"
                value={formData.expectedReturnTime}
                onChange={e => setFormData({ ...formData, expectedReturnTime: e.target.value })}
                required
              />
            </label>

            <label style={{ gridColumn: "1 / -1" }}>
              {t.notesLabel}
              <input
                value={formData.notes}
                onChange={e => setFormData({ ...formData, notes: e.target.value })}
                placeholder={t.notesPlaceholder}
              />
            </label>
          </div>

          <div className="form-actions">
            <button type="button" className="secondary-btn" onClick={onClose}>{tc.cancel}</button>
            <button type="submit" className="primary-btn">
              <Check size={14}/> {t.confirmBorrowBtn}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

function ReturnModal({ device, onConfirm, onClose, lang = "vi" }) {
  const t = translations[lang]?.devices || translations.vi.devices;
  const tc = translations[lang]?.common || translations.vi.common;
  const isEn = lang === "en";

  const displayName = isEn ? (device.nameEn || device.name) : device.name;
  const [actualReturnTime, setActualReturnTime] = useState(getLocalIsoString(new Date()));

  const isOverdue = device.expectedReturnTime && new Date(actualReturnTime) > new Date(device.expectedReturnTime);

  function submit(e) {
    e.preventDefault();
    onConfirm({ actualReturnTime });
  }

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal-card" onClick={e => e.stopPropagation()} style={{ maxWidth: "520px" }}>
        <div className="modal-header">
          <div>
            <h3 style={{ margin: 0 }}>{t.returnModalTitle.replace("{name}", displayName)}</h3>
            <span className="code-pill" style={{ marginTop: "4px" }}>{tc.codePrefix} {device.code}</span>
          </div>
          <button className="modal-close" onClick={onClose}><X size={18}/></button>
        </div>

        <form onSubmit={submit}>
          <div style={{ background: "#f8fafc", border: "1px solid #e2e8f0", borderRadius: "8px", padding: "14px", marginBottom: "16px", fontSize: "11px" }}>
            <p style={{ margin: "0 0 8px", color: "#334155" }}>
              <span dangerouslySetInnerHTML={{
                __html: t.returnBorrowerInfo
                  .replace("{borrower}", device.borrower || "")
                  .replace("{className}", device.borrowerClass || "")
                  .replace("{time}", formatDateTime(device.borrowTime, lang))
              }} />
            </p>
            <p style={{ margin: "0 0 8px", color: "#334155" }}>
              <span dangerouslySetInnerHTML={{
                __html: t.returnExpectedInfo.replace("{time}", formatDateTime(device.expectedReturnTime, lang))
              }} />
            </p>
            <div style={{ display: "flex", alignItems: "center", gap: "8px", marginTop: "10px" }}>
              {isOverdue ? (
                <span className="overdue-tag">
                  <Clock3 size={11}/> {t.returnStatusOverdue}
                </span>
              ) : (
                <span className="ontime-tag">
                  <Check size={11}/> {t.returnStatusOnTime}
                </span>
              )}
              <span style={{ fontSize: "10px", color: "#64748b" }}>
                {t.returnLocation.replace("{locker}", device.locker_id || "L01")}
              </span>
            </div>
          </div>

          <label style={{ display: "block", fontSize: "10px", fontWeight: "600", color: "#334155" }}>
            {t.actualReturnTimeInput}
            <input
              type="datetime-local"
              style={{ display: "block", width: "100%", marginTop: "8px", padding: "10px", border: "1px solid #e2e8f0", borderRadius: "7px", fontSize: "11px" }}
              value={actualReturnTime}
              onChange={e => setActualReturnTime(e.target.value)}
              required
            />
          </label>

          <div className="form-actions">
            <button type="button" className="secondary-btn" onClick={onClose}>{tc.cancel}</button>
            <button type="submit" className="primary-btn">
              <Check size={14}/> {t.confirmReturnBtn}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

// ==========================================
// PAGE: REPORTS & EXPORT
// ==========================================
function ReportsPage({ bookings, lockerLogs, entryLogs, lockers, devices, lang = "vi" }) {
  const t = translations[lang]?.reports || translations.vi.reports;
  const tc = translations[lang]?.common || translations.vi.common;
  const tcat = translations[lang]?.categories || translations.vi.categories;

  const borrowedDevices = devices.filter(d => d.borrower || d.status === "Đang sử dụng" || d.status === "Đang mượn").length;

  const categories = useMemo(() => {
    const unique = Array.from(new Set(devices.map(d => d.category).filter(Boolean)));
    return unique.length ? unique : [
      "Thiết bị chế tạo",
      "Bộ kít lập trình",
      "Thiết bị điện tử",
      "Dụng cụ chế tạo",
      "Linh kiện điện tử",
      "Vật tư tiêu hao"
    ];
  }, [devices]);

  return (
    <>
      <PageHeading
        eyebrow={t.eyebrow}
        title={t.title}
        description={t.desc}
        action={
          <button className="secondary-btn" onClick={() => window.print()}>
            <FileSpreadsheet size={15}/> {t.printBtn}
          </button>
        }
      />

      <div className="stats-grid">
        <Stat icon={CalendarDays} label={t.statBookings} value={bookings.length} hint={t.statBookingsHint} tone="blue"/>
        <Stat icon={Archive} label={t.statLockerLogs} value={lockerLogs.length} hint={t.statLockerLogsHint} tone="green"/>
        <Stat icon={Camera} label={t.statCameraLogs} value={entryLogs.length} hint={t.statCameraLogsHint} tone="purple"/>
        <Stat icon={Package} label={t.statBorrowed} value={borrowedDevices} hint={t.statBorrowedHint.replace("{total}", devices.length)} tone="orange"/>
      </div>

      <div className="dashboard-grid">
        <section className="panel">
          <div className="panel-head">
            <div>
              <h3>{t.chartTitle}</h3>
              <p>{t.chartDesc}</p>
            </div>
            <Package size={18} className="muted"/>
          </div>

          <div className="chart-bar-container">
            {categories.map(cat => {
              const count = devices.filter(d => d.category === cat).length;
              const percent = devices.length ? Math.round((count / devices.length) * 100) : 0;
              return (
                <div className="chart-row" key={cat}>
                  <div className="chart-label">{tcat[cat] || cat}</div>
                  <div className="chart-track">
                    <div className="chart-fill" style={{ width: `${percent}%` }}/>
                  </div>
                  <div className="chart-val">{count} {tc.itemsUnit}</div>
                </div>
              );
            })}
          </div>
        </section>

        <section className="panel">
          <div className="panel-head">
            <div>
              <h3>{t.exportTitle}</h3>
              <p>{t.exportDesc}</p>
            </div>
            <Download size={18} className="muted"/>
          </div>

          <div style={{ display: "grid", gap: "10px", marginTop: "15px" }}>
            <a href="#" onClick={(e) => handleCsv(e, "bookings")} className="secondary-btn" style={{ textDecoration: "none", justifyContent: "flex-start" }}>
              <CalendarDays size={16}/> {t.exportBookings}
            </a>
            <a href="#" onClick={(e) => handleCsv(e, "devices")} className="secondary-btn" style={{ textDecoration: "none", justifyContent: "flex-start" }}>
              <Package size={16}/> {t.exportDevices}
            </a>
            <a href="#" onClick={(e) => handleCsv(e, "shelf-logs")} className="secondary-btn" style={{ textDecoration: "none", justifyContent: "flex-start" }}>
              <Archive size={16}/> {t.exportLockers}
            </a>
            <a href="#" onClick={(e) => handleCsv(e, "entry-logs")} className="secondary-btn" style={{ textDecoration: "none", justifyContent: "flex-start" }}>
              <Camera size={16}/> {t.exportCamera}
            </a>
          </div>

          <div className="info-callout" style={{ marginTop: "18px" }}>
            {t.exportCallout}
          </div>
        </section>
      </div>
    </>
  );
}

// ==========================================
// MODAL: ĐỔI VAI TRÒ (chỉ admin)
// ==========================================
function AuthModal({ currentUser, verifiedRole, onSwitchRole, onClose, lang = "vi" }) {
  const t = translations[lang]?.auth || translations.vi.auth;
  const tc = translations[lang]?.common || translations.vi.common;
  const tr = translations[lang]?.roles || translations.vi.roles;
  const isEn = lang === "en";
  // Chỉ liệt kê vai trò mà tài khoản đã xác thực được phép dùng (admin: tất cả)
  const options = mockUsers.filter((u) => canSwitchToRole(verifiedRole, u.role));

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h3>{t.title}</h3>
          <button className="modal-close" onClick={onClose}><X size={18}/></button>
        </div>
        <p style={{ fontSize: "11px", color: "#667788", margin: "0 0 16px" }}>{t.desc}</p>
        <div style={{ display: "grid", gap: "10px" }}>
          {options.map((u) => {
            const current = u.role === currentUser.role;
            return (
              <div
                key={u.role}
                role="button"
                tabIndex={0}
                onClick={() => onSwitchRole(u.role)}
                onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onSwitchRole(u.role); } }}
                style={{
                  border: current ? "2px solid #168e7e" : "1px solid #dce4ed",
                  background: current ? "#eff9f6" : "white",
                  borderRadius: "10px",
                  padding: "12px 14px",
                  display: "flex",
                  alignItems: "center",
                  gap: "12px",
                  cursor: "pointer",
                  transition: "all .15s"
                }}
              >
                <div className="avatar" style={{ background: u.role === "admin" ? "#d7eee9" : "#e8f1ff", color: u.role === "admin" ? "#147a6b" : "#397ad1" }}>
                  {(tr[u.role] || u.role).slice(0, 2).toUpperCase()}
                </div>
                <div style={{ flex: 1 }}>
                  <b style={{ fontSize: "12px", color: "#17283d" }}>{tr[u.role] || u.role}</b>
                  <span style={{ display: "block", fontSize: "10px", color: "#78889a" }}>
                    {isEn ? (u.departmentEn || u.department) : u.department}
                  </span>
                </div>
                {current && <span className="status-pill approved">✓</span>}
              </div>
            );
          })}
        </div>
        <div className="form-actions">
          <button type="button" className="secondary-btn" onClick={onClose}>{tc.close}</button>
        </div>
      </div>
    </div>
  );
}