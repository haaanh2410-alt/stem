import React, { useEffect, useRef, useState } from "react";
import {
  BookOpen, ClipboardList, Cpu, Eye, EyeOff, GraduationCap, KeyRound,
  Landmark, ShieldCheck, Users, X, FileText
} from "lucide-react";
import { translations } from "./translations";
import { api } from "./api.js";

// Mật khẩu của từng vị trí được kiểm tra trên máy chủ (không còn nằm trong mã giao diện).

// File PDF minh chứng bảo mật email: đặt trong thư mục public/ của dự án (xem hướng dẫn)
export const EMAIL_PRIVACY_PDF_URL = "/minh-chung-bao-mat-email.pdf";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const STUDENT_ID_RE = /^[A-Za-z0-9._-]{1,30}$/;

const PROFILE_TEXT = {
  vi: {
    infoTitle: "Thông tin người dùng",
    fullName: "Họ và tên", fullNamePh: "Nguyễn Văn A",
    className: "Lớp", classNamePh: "VD: 11 Tin",
    studentId: "Mã học sinh", studentIdPh: "VD: HS2026001", studentIdHint: "(bắt buộc với học sinh)",
    email: "Email", emailPh: "ten@example.com",
    pdfLink: "Xem minh chứng bảo mật email (PDF)",
    consent: "Tôi đồng thuận việc chia sẻ email cho việc đăng kí lịch sử dụng stem",
    errName: "Vui lòng nhập họ và tên.",
    errClass: "Vui lòng nhập lớp.",
    errStudentId: "Học sinh cần nhập mã học sinh.",
    errStudentIdFormat: "Mã học sinh chỉ gồm chữ, số, dấu . _ - (tối đa 30 ký tự).",
    errEmail: "Email không hợp lệ.",
    errConsent: "Bạn cần tích đồng thuận để tiếp tục.",
    errBanner: "Vui lòng điền đủ thông tin và tích đồng thuận trước khi chọn vị trí."
  },
  en: {
    infoTitle: "User information",
    fullName: "Full name", fullNamePh: "John Smith",
    className: "Class", classNamePh: "e.g. 11 CS",
    studentId: "Student ID", studentIdPh: "e.g. HS2026001", studentIdHint: "(required for students)",
    email: "Email", emailPh: "name@example.com",
    pdfLink: "View email security evidence (PDF)",
    consent: "I consent to sharing my email for registering to use the STEM room schedule.",
    errName: "Please enter your full name.",
    errClass: "Please enter your class.",
    errStudentId: "Students must enter a student ID.",
    errStudentIdFormat: "Student ID may only contain letters, digits and . _ - (max 30 characters).",
    errEmail: "Invalid email address.",
    errConsent: "You must give consent to continue.",
    errBanner: "Please complete the information and tick the consent box before choosing a role."
  }
};

const fieldStyles = {
  grid: { display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: "12px", margin: "8px 0 14px" },
  label: { display: "block", fontSize: "12px", fontWeight: 600, marginBottom: "4px", color: "#17283d" },
  input: (hasError) => ({
    width: "100%", boxSizing: "border-box", padding: "9px 11px", fontSize: "13px", borderRadius: "8px",
    border: hasError ? "1px solid #c62828" : "1px solid #cfd9e4", background: "#fff", color: "#17283d"
  }),
  error: { color: "#c62828", fontSize: "11px", marginTop: "3px" },
  pdfRow: { display: "flex", alignItems: "center", gap: "8px", fontSize: "13px", margin: "4px 0 10px" },
  pdfLink: { color: "#168e7e", fontWeight: 600, textDecoration: "underline" },
  consent: { display: "flex", alignItems: "flex-start", gap: "9px", fontSize: "13px", color: "#17283d", cursor: "pointer", margin: "6px 0 4px" }
};

function ProfileField({ label, hint, required, error, children }) {
  return (
    <div>
      <label style={fieldStyles.label}>
        {label}{required && <span style={{ color: "#c62828" }}> *</span>}
        {hint && <span style={{ fontWeight: 400, color: "#78889a" }}> {hint}</span>}
      </label>
      {children}
      {error && <div style={fieldStyles.error} role="alert">{error}</div>}
    </div>
  );
}

// Thứ tự hiển thị các vị trí trên màn hình đăng nhập
const ROLE_ORDER = ["admin", "principal", "teacher", "manager", "student", "guest"];

const ROLE_ICONS = {
  admin: ShieldCheck,
  principal: Landmark,
  teacher: GraduationCap,
  manager: ClipboardList,
  student: BookOpen,
  guest: Users
};

// ==========================================
// POPUP: NHẬP MÃ XÁC THỰC (một ô duy nhất)
// ==========================================
export function AccessCodeModal({ role, username, profile, lang = "vi", onSuccess, onCancel }) {
  const t = translations[lang]?.auth || translations.vi.auth;
  const roleLabel = (translations[lang]?.roles || translations.vi.roles)[role] || role;

  const [code, setCode] = useState("");
  const [error, setError] = useState("");
  const [visible, setVisible] = useState(false);
  const [busy, setBusy] = useState(false);
  const inputRef = useRef(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  useEffect(() => {
    function onKeyDown(e) {
      if (e.key === "Escape") onCancel();
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onCancel]);

  async function handleSubmit(e) {
    e.preventDefault();
    const entered = code.trim();
    if (!entered || busy) {
      if (!entered) setError(t.codeError);
      return;
    }

    setBusy(true);
    try {
      const { user, profile: savedProfile } = await api.login(username, entered, profile);
      onSuccess(user, savedProfile); // dữ liệu do máy chủ xác nhận (token đã lưu trong api.js)
    } catch (err) {
      setError(err.status === 401 ? t.codeError : err.message);
      setCode("");
      inputRef.current?.focus();
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="modal-overlay login-code-overlay" onClick={onCancel}>
      <form className="modal-card login-code-card" onClick={(e) => e.stopPropagation()} onSubmit={handleSubmit} noValidate>
        <div className="modal-header">
          <h3>{t.codeTitle}</h3>
          <button type="button" className="modal-close" onClick={onCancel} aria-label={t.cancel}>
            <X size={18} />
          </button>
        </div>

        <div className="login-code-role">
          <KeyRound size={15} />
          <span>{t.selectedRole}: <b>{roleLabel}</b></span>
        </div>

        <label className="login-code-label" htmlFor="access-code-input">{t.codeLabel}</label>
        <div className={`login-code-field ${error ? "has-error" : ""}`}>
          <input
            id="access-code-input"
            ref={inputRef}
            type={visible ? "text" : "password"}
            value={code}
            onChange={(e) => { setCode(e.target.value); if (error) setError(""); }}
            placeholder={t.codePlaceholder}
            autoComplete="off"
            spellCheck={false}
          />
          <button
            type="button"
            className="login-code-eye"
            onClick={() => setVisible((v) => !v)}
            title={visible ? t.hideCode : t.showCode}
            aria-label={visible ? t.hideCode : t.showCode}
          >
            {visible ? <EyeOff size={16} /> : <Eye size={16} />}
          </button>
        </div>

        {error && <div className="form-error login-code-error" role="alert">{error}</div>}

        <div className="form-actions">
          <button type="button" className="secondary-btn" onClick={onCancel}>{t.cancel}</button>
          <button type="submit" className="primary-btn" disabled={busy}>{t.confirm}</button>
        </div>
      </form>
    </div>
  );
}

// ==========================================
// MÀN HÌNH ĐĂNG NHẬP BẮT BUỘC TRƯỚC KHI VÀO HỆ THỐNG
// ==========================================
export function LoginScreen({ users, lang = "vi", onToggleLang, onLogin }) {
  const t = translations[lang]?.auth || translations.vi.auth;
  const tr = translations[lang]?.roles || translations.vi.roles;
  const isEn = lang === "en";
  const L = isEn ? PROFILE_TEXT.en : PROFILE_TEXT.vi;

  const [pendingUser, setPendingUser] = useState(null);
  const [form, setForm] = useState({ fullName: "", className: "", studentId: "", email: "" });
  const [consent, setConsent] = useState(false);
  const [attemptRole, setAttemptRole] = useState(null);
  const [showErrors, setShowErrors] = useState(false);
  const formRef = useRef(null);

  const options = ROLE_ORDER
    .map((role) => users.find((u) => u.role === role))
    .filter(Boolean);

  const setField = (key) => (e) => setForm((f) => ({ ...f, [key]: e.target.value }));

  function validate(role) {
    const e = {};
    const email = form.email.trim();
    const studentId = form.studentId.trim();
    if (form.fullName.trim().length < 2) e.fullName = L.errName;
    if (!form.className.trim()) e.className = L.errClass;
    if (role === "student" && !studentId) e.studentId = L.errStudentId;
    else if (studentId && !STUDENT_ID_RE.test(studentId)) e.studentId = L.errStudentIdFormat;
    if (!EMAIL_RE.test(email) || email.length > 254) e.email = L.errEmail;
    if (!consent) e.consent = L.errConsent;
    return e;
  }

  const errors = showErrors ? validate(attemptRole) : {};

  function handleChooseRole(user) {
    const found = validate(user.role);
    if (Object.keys(found).length > 0) {
      setAttemptRole(user.role);
      setShowErrors(true);
      formRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
      return;
    }
    setShowErrors(false);
    setPendingUser(user);
  }

  const profile = {
    fullName: form.fullName.trim(),
    className: form.className.trim(),
    studentId: form.studentId.trim(),
    email: form.email.trim(),
    consent
  };

  return (
    <div className="login-page">
      <button type="button" className="user-selector-btn login-lang-btn" onClick={onToggleLang}
        title={isEn ? "Switch Language" : "Chuyển đổi ngôn ngữ"}>
        {isEn ? "🇬🇧 EN" : "🇻🇳 VI"}
      </button>

      <div className="login-shell">
        <div className="login-brand">
          <div className="brand-icon"><Cpu size={26} /></div>
          <div>
            <strong>SMART STEM</strong>
            <span>ROOM MANAGEMENT</span>
          </div>
        </div>

        <h1 className="login-title">{t.loginTitle}</h1>
        <p className="login-desc">{t.loginDesc}</p>

        {/* Thông tin người dùng */}
        <div ref={formRef} className="login-section-label">{L.infoTitle}</div>
        <div style={fieldStyles.grid}>
          <ProfileField label={L.fullName} required error={errors.fullName}>
            <input style={fieldStyles.input(errors.fullName)} value={form.fullName} onChange={setField("fullName")}
              placeholder={L.fullNamePh} autoComplete="name" maxLength={100} />
          </ProfileField>
          <ProfileField label={L.className} required error={errors.className}>
            <input style={fieldStyles.input(errors.className)} value={form.className} onChange={setField("className")}
              placeholder={L.classNamePh} maxLength={100} />
          </ProfileField>
          <ProfileField label={L.studentId} hint={L.studentIdHint} error={errors.studentId}>
            <input style={fieldStyles.input(errors.studentId)} value={form.studentId} onChange={setField("studentId")}
              placeholder={L.studentIdPh} autoComplete="off" maxLength={30} />
          </ProfileField>
          <ProfileField label={L.email} required error={errors.email}>
            <input style={fieldStyles.input(errors.email)} type="email" value={form.email} onChange={setField("email")}
              placeholder={L.emailPh} autoComplete="email" maxLength={254} />
          </ProfileField>
        </div>

        {/* Link minh chứng bảo mật email */}
        <div style={fieldStyles.pdfRow}>
          <FileText size={16} />
          <a href={EMAIL_PRIVACY_PDF_URL} target="_blank" rel="noopener noreferrer" style={fieldStyles.pdfLink}>
            {L.pdfLink}
          </a>
        </div>

        {/* Đồng thuận chia sẻ email */}
        <label style={fieldStyles.consent}>
          <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)}
            style={{ marginTop: "2px" }} />
          <span>{L.consent}</span>
        </label>
        {errors.consent && <div style={fieldStyles.error} role="alert">{errors.consent}</div>}

        {showErrors && Object.keys(errors).length > 0 && (
          <div className="form-error" role="alert" style={{ marginTop: "10px" }}>{L.errBanner}</div>
        )}

        <div className="login-section-label" style={{ marginTop: "16px" }}>{t.chooseRole}</div>
        <div className="login-role-grid">
          {options.map((u) => {
            const Icon = ROLE_ICONS[u.role] || Users;
            return (
              <button key={u.role} type="button" className="login-role-card" onClick={() => handleChooseRole(u)}>
                <span className={`login-role-icon role-${u.role}`}><Icon size={22} /></span>
                <b>{tr[u.role] || u.role}</b>
                <small>{isEn ? (u.departmentEn || u.department) : u.department}</small>
              </button>
            );
          })}
        </div>
      </div>

      {pendingUser && (
        <AccessCodeModal
          role={pendingUser.role}
          username={pendingUser.username}
          profile={profile}
          lang={lang}
          onCancel={() => setPendingUser(null)}
          onSuccess={(user, savedProfile) => {
            setPendingUser(null);
            onLogin(user, savedProfile);
          }}
        />
      )}
    </div>
  );
}
