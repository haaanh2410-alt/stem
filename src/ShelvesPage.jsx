import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle, Archive, Camera, CheckCircle2, Cpu, Download, QrCode, Scale, VideoOff, X
} from "lucide-react";
import { translations, translateLockerName, translateLockerLocation } from "./translations";
import { api } from "./api.js";

const SIM_ROLES = ["admin", "manager", "teacher"]; // mô phỏng cảm biến
const CALIBRATE_ROLES = ["admin", "manager"];
const SCAN_ROLES = ["admin", "manager", "teacher", "student"]; // quét QR mượn
const EXPORT_ROLES = ["admin", "principal", "manager"];

const SOURCE_KEYS = {
  "Quét QR": "srcQr",
  "Trang thiết bị": "srcDevicesPage",
  "Mô phỏng": "srcSim",
  "Cảm biến HX711": "srcSensor",
  "Web": "srcWeb"
};

// 1000 g -> "1 kg", 974.4 g -> "0.974 kg"
const fmtKg = (grams) => {
  const kg = (Number(grams) || 0) / 1000;
  return `${Number.isInteger(kg) ? kg : kg.toFixed(3).replace(/0+$/, "")} kg`;
};

const ESP32_SNIPPET = `// ESP32 + HX711 (thư viện "HX711" của bogde)
#include <WiFi.h>
#include <HTTPClient.h>
#include "HX711.h"

HX711 scale;   // scale.begin(DOUT_PIN, SCK_PIN); scale.set_scale(HE_SO_HIEU_CHUAN);

void sendWeight(float grams) {
  HTTPClient http;
  http.begin("https://TEN-MIEN-CUA-BAN/api/shelves/S01/weight");   // S02 cho Kệ 02
  http.addHeader("Content-Type", "application/json");
  http.addHeader("X-Device-Key", "DEVICE_API_KEY_TRONG_FILE_ENV");
  http.PUT("{\\"weightG\\":" + String(grams, 1) + "}");
  http.end();
}

// Khi kệ đầy đủ thiết bị: bấm "Lấy khối lượng hiện tại làm chuẩn" trên web để hiệu chuẩn.`;

// ==========================================================
// CAMERA QUÉT QR (BarcodeDetector nếu có, nếu không dùng jsQR)
// ==========================================================
function QrScanPanel({ shelf, shelfDevices, onScan, t, isEn }) {
  const [active, setActive] = useState(false);
  const [error, setError] = useState("");
  const [manual, setManual] = useState("");
  const videoRef = useRef(null);
  const canvasRef = useRef(null);
  const streamRef = useRef(null);
  const timerRef = useRef(null);
  const lastRef = useRef({ value: "", at: 0 });
  const onScanRef = useRef(onScan);

  useEffect(() => { onScanRef.current = onScan; }, [onScan]);

  const stop = useCallback(() => {
    clearTimeout(timerRef.current);
    if (streamRef.current) streamRef.current.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
    if (videoRef.current) videoRef.current.srcObject = null;
    setActive(false);
  }, []);

  useEffect(() => stop, [stop]); // tắt camera khi rời trang

  async function start() {
    setError("");
    if (!navigator.mediaDevices?.getUserMedia) {
      setError(t.camUnsupported);
      return;
    }
    try {
      streamRef.current = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: "environment" }, width: { ideal: 1280 } },
        audio: false
      });
      setActive(true);
    } catch (err) {
      setError(err && err.name === "NotAllowedError" ? t.camDenied : t.camFailed);
    }
  }

  // Vòng lặp quét: 4 lần/giây
  useEffect(() => {
    if (!active) return undefined;
    let cancelled = false;

    (async () => {
      const video = videoRef.current;
      if (!video || !streamRef.current) return;
      video.srcObject = streamRef.current;
      video.muted = true;
      video.setAttribute("playsinline", "true"); // bắt buộc trên iPhone
      try { await video.play(); } catch { /* người dùng chưa tương tác */ }

      let detector = null;
      let jsQR = null;
      if ("BarcodeDetector" in window) {
        try { detector = new window.BarcodeDetector({ formats: ["qr_code"] }); } catch { detector = null; }
      }
      if (!detector) {
        try { jsQR = (await import("jsqr")).default; } catch { setError(t.camNoDecoder); }
      }
      const canvas = canvasRef.current;
      const ctx = canvas ? canvas.getContext("2d", { willReadFrequently: true }) : null;

      const tick = async () => {
        if (cancelled) return;
        let value = "";
        try {
          if (video.readyState >= 2 && video.videoWidth) {
            if (detector) {
              const found = await detector.detect(video);
              value = (found[0] && found[0].rawValue) || "";
            } else if (jsQR && ctx) {
              const scale = Math.min(1, 640 / video.videoWidth);
              canvas.width = Math.round(video.videoWidth * scale);
              canvas.height = Math.round(video.videoHeight * scale);
              ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
              const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
              const result = jsQR(img.data, img.width, img.height, { inversionAttempts: "dontInvert" });
              value = result ? result.data : "";
            }
          }
        } catch { /* khung hình lỗi: bỏ qua */ }

        if (value) {
          const now = Date.now();
          const last = lastRef.current;
          // cùng một mã chỉ nhận lại sau 3,5 giây (tránh mượn nhiều lần khi giữ mã trước camera)
          if (value !== last.value || now - last.at > 3500) {
            lastRef.current = { value, at: now };
            await onScanRef.current(value);
          }
        }
        if (!cancelled) timerRef.current = setTimeout(tick, 250);
      };
      tick();
    })();

    return () => { cancelled = true; clearTimeout(timerRef.current); };
  }, [active, t]);

  function submitManual(e) {
    e.preventDefault();
    onScan(manual);
    setManual("");
  }

  return (
    <div className="shelf-qr">
      <div className="shelf-section-title" style={{ display: "flex", alignItems: "center", gap: "6px" }}>
        <QrCode size={14} /> {t.qrTitle}
      </div>
      <p style={{ fontSize: "12px", color: "#6d7c8e", margin: "0 0 10px" }}>{t.qrHint}</p>

      {!active ? (
        <button type="button" className="primary-btn" onClick={start}>
          <Camera size={15} /> {t.qrStartCam}
        </button>
      ) : (
        <>
          <div className="qr-video-wrap">
            <video ref={videoRef} className="qr-video" playsInline muted />
            <div className="qr-frame" />
            <div className="qr-status">{t.qrScanning}</div>
          </div>
          <button type="button" className="secondary-btn" onClick={stop}>
            <VideoOff size={15} /> {t.qrStopCam}
          </button>
        </>
      )}
      <canvas ref={canvasRef} style={{ display: "none" }} />
      {error && <div className="qr-error" role="alert">{error}</div>}

      <form onSubmit={submitManual} style={{ marginTop: "14px" }}>
        <div style={{ fontSize: "11px", fontWeight: 700, color: "#58687b", marginBottom: "7px" }}>{t.qrManualLabel}</div>
        <div className="qr-manual">
          <select value="" onChange={(e) => setManual(e.target.value)} aria-label={t.qrPick}>
            <option value="">{t.qrPick}</option>
            {shelfDevices.map((d) => (
              <option key={d.id ?? d.code} value={d.code}>
                {d.code} — {(isEn ? d.nameEn || d.name : d.name).slice(0, 60)}
              </option>
            ))}
          </select>
          <input
            value={manual}
            onChange={(e) => setManual(e.target.value)}
            placeholder={t.qrManualPlaceholder}
            autoComplete="off"
            spellCheck={false}
          />
          <button type="submit" className="secondary-btn">
            <QrCode size={15} /> {t.qrScanBtn}
          </button>
        </div>
      </form>
    </div>
  );
}

// ==========================================================
// THẺ MỘT KỆ
// ==========================================================
function ShelfCard({ shelf, devices, perms, lang, t, onSimulate, onCalibrate, onScan }) {
  const isEn = lang === "en";
  const ok = shelf.complete;

  const shelfDevices = useMemo(
    () => devices
      .filter((d) => d.type === "main" && (shelf.lockerIds || []).includes(d.locker_id)) // chỉ các bộ chính
      .sort((a, b) => String(a.locker_id).localeCompare(String(b.locker_id)) || String(a.code).localeCompare(String(b.code), undefined, { numeric: true })),
    [devices, shelf.lockerIds]
  );

  const totalQty = shelfDevices.reduce((s, d) => s + (Number(d.quantity) || 0), 0);
  const presentQty = shelfDevices.reduce((s, d) => s + (d.available != null ? Number(d.available) : Number(d.quantity) || 0), 0);

  const pct = shelf.standardWeightG > 0 ? Math.min(100, (shelf.currentWeightG / shelf.standardWeightG) * 100) : 0;
  const missingG = Math.max(0, shelf.standardWeightG - shelf.currentWeightG);

  return (
    <section className={`panel shelf-card ${ok ? "ok" : "bad"}`} aria-live="polite">
      <div className="shelf-card-head">
        <div>
          <h3>{translateLockerName(shelf.name, lang)}</h3>
          <p>{translateLockerLocation(shelf.location, lang)}</p>
        </div>
        <span className={`shelf-badge ${ok ? "ok" : "bad"}`}>
          {ok ? <CheckCircle2 size={15} /> : <AlertCircle size={15} />}
          {ok ? t.statusFull : t.statusShort}
        </span>
      </div>

      <div className="shelf-body">
        {/* Cảm biến trọng lực */}
        <div>
          <div className="shelf-section-title" style={{ display: "flex", alignItems: "center", gap: "6px" }}>
            <Scale size={14} /> {t.sensorTitle}
          </div>
          <div className="shelf-weight-row">
            <span className="shelf-weight-now">{fmtKg(shelf.currentWeightG)}</span>
            <span className="shelf-weight-std">/ {fmtKg(shelf.standardWeightG)} {t.weightStandard.toLowerCase()}</span>
          </div>
          <div className="shelf-gauge" role="img" aria-label={`${pct.toFixed(0)}%`}>
            <div className="shelf-gauge-fill" style={{ width: `${pct}%` }} />
            <div className="shelf-gauge-mark" style={{ left: `${Math.min(100, (shelf.minRatio || 0.98) * 100)}%` }} title={t.weightThreshold} />
          </div>
          <div className="shelf-meta">
            <span>{t.weightThreshold}: <b>≥ {fmtKg(shelf.thresholdG)}</b> ({Math.round((shelf.minRatio || 0.98) * 100)}%)</span>
            <span>{t.countLabel}: <b>{presentQty}/{totalQty}</b></span>
            <span>{t.updated}: <b>{shelf.updatedAt || "--:--"}</b></span>
          </div>
          {!ok && <div className="shelf-missing">{t.weightMissing} {fmtKg(missingG)}</div>}
        </div>

        {/* Mô phỏng cảm biến */}
        {perms.sim && (
          <div>
            <div className="shelf-section-title">{t.simTitle}</div>
            <div className="shelf-sim">
              <button type="button" className="secondary-btn sim-full" onClick={() => onSimulate(shelf, "full")}>
                <CheckCircle2 size={15} /> {t.simFull}
              </button>
              <button type="button" className="secondary-btn sim-short" onClick={() => onSimulate(shelf, "short")}>
                <AlertCircle size={15} /> {t.simShort}
              </button>
              {perms.calibrate && (
                <button type="button" className="text-btn" onClick={() => onCalibrate(shelf)}>{t.calibrate}</button>
              )}
            </div>
          </div>
        )}

        {/* Danh sách thiết bị trên kệ */}
        <div>
          <div className="shelf-section-title">{t.devicesTitle.replace("{count}", shelfDevices.length)}</div>
          {shelfDevices.length === 0 ? (
            <p style={{ fontSize: "12px", color: "#8a98a8", margin: 0 }}>{t.noDevices}</p>
          ) : (
            <div className="shelf-devices">
              {shelfDevices.map((d) => {
                const qty = Number(d.quantity) || 0;
                const avail = d.available != null ? Number(d.available) : qty;
                const state = avail <= 0 ? "borrowed" : avail < qty ? "partial" : "ready";
                return (
                  <div className="shelf-device" key={d.id ?? d.code}>
                    <span className="code-pill">{d.code}</span>
                    <span className="shelf-device-name" title={isEn ? d.nameEn || d.name : d.name}>
                      {isEn ? d.nameEn || d.name : d.name}
                    </span>
                    <span className="shelf-device-qty">{avail}/{qty}</span>
                    <span className={`dev-chip ${state === "ready" ? "ready" : "borrowed"}`}>
                      {state === "ready" ? t.devReady : state === "partial" ? t.devPartial : t.devBorrowed}
                    </span>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Camera quét QR */}
        {perms.scan && (
          <QrScanPanel
            shelf={shelf}
            shelfDevices={shelfDevices}
            onScan={(code) => onScan(shelf, code)}
            t={t}
            isEn={isEn}
          />
        )}
      </div>
    </section>
  );
}

// ==========================================================
// TRANG KỆ THIẾT BỊ
// ==========================================================
export default function ShelvesPage({
  shelves, logs, devices, role, onSimulate, onCalibrate, onScan, lang = "vi"
}) {
  const t = translations[lang]?.shelves || translations.vi.shelves;
  const isEn = lang === "en";
  const [notice, setNotice] = useState(null);
  const [showGuide, setShowGuide] = useState(false);
  const [filter, setFilter] = useState("all");

  const perms = {
    sim: SIM_ROLES.includes(role),
    calibrate: CALIBRATE_ROLES.includes(role),
    scan: SCAN_ROLES.includes(role)
  };

  useEffect(() => {
    if (!notice) return undefined;
    const timer = setTimeout(() => setNotice(null), 8000);
    return () => clearTimeout(timer);
  }, [notice]);

  const label = (shelf) => translateLockerName(shelf.name, lang);
  const deviceName = (code, fallback) => {
    const d = devices.find((x) => x.code === code);
    return isEn ? (d && (d.nameEn || d.name)) || fallback : (d && d.name) || fallback;
  };

  async function handleScan(shelf, rawCode) {
    const code = String(rawCode || "").trim();
    if (!code) {
      setNotice({ type: "error", text: t.qrNeedCode });
      return;
    }
    try {
      const res = await onScan(shelf.id, code);
      setNotice({
        type: "success",
        text: t.scanSuccess
          .replace("{device}", deviceName(res.device && res.device.code, res.device && res.device.name))
          .replace("{shelf}", label(shelf))
      });
    } catch (err) {
      setNotice({ type: "error", text: err.message });
    }
  }

  async function handleSimulate(shelf, mode) {
    try {
      const res = await onSimulate(shelf.id, mode);
      const updated = res.shelf;
      setNotice({
        type: updated.complete ? "success" : "error",
        text: t.weightUpdated
          .replace("{shelf}", label(shelf))
          .replace("{weight}", fmtKg(updated.currentWeightG))
          .replace("{status}", updated.complete ? t.statusFull : t.statusShort)
      });
    } catch (err) {
      setNotice({ type: "error", text: err.message });
    }
  }

  async function handleCalibrate(shelf) {
    const msg = t.calibrateConfirm.replace("{weight}", fmtKg(shelf.currentWeightG)).replace("{shelf}", label(shelf));
    if (!window.confirm(msg)) return;
    try {
      const res = await onCalibrate(shelf.id);
      setNotice({
        type: "success",
        text: t.calibrated.replace("{shelf}", label(shelf)).replace("{weight}", fmtKg(res.shelf.standardWeightG))
      });
    } catch (err) {
      setNotice({ type: "error", text: err.message });
    }
  }

  const fullCount = shelves.filter((s) => s.complete).length;
  const eventLabel = { borrow: t.evBorrow, return: t.evReturn, weight: t.evWeight, calibrate: t.evCalibrate };
  const rows = logs.filter((x) => filter === "all" || x.shelfId === filter);

  return (
    <>
      <div className="page-heading">
        <div>
          <div className="eyebrow">{t.eyebrow}</div>
          <h1>{t.title}</h1>
          <p>{t.desc}</p>
        </div>
        {perms.sim && (
          <button className="secondary-btn" onClick={() => setShowGuide((v) => !v)}>
            <Cpu size={15} /> {showGuide ? t.guideBtnClose : t.guideBtnOpen}
          </button>
        )}
      </div>

      {notice && (
        <div className={`shelf-banner ${notice.type}`} role="status">
          {notice.type === "success" ? <CheckCircle2 size={18} /> : <AlertCircle size={18} />}
          <span>{notice.text}</span>
          <button type="button" onClick={() => setNotice(null)} aria-label="Close"><X size={16} /></button>
        </div>
      )}

      {showGuide && (
        <section className="panel" style={{ marginBottom: "16px", background: "#f8fbff", borderColor: "#cde1f5" }}>
          <p style={{ fontSize: "12px", color: "#445566", marginTop: 0 }}>{t.guideText}</p>
          <pre className="code-box" style={{ whiteSpace: "pre", margin: 0 }}>{ESP32_SNIPPET}</pre>
        </section>
      )}

      <div className="shelf-summary">
        <div><span>{t.summaryTotal}</span><b>{shelves.length}</b></div>
        <div><span>{t.summaryFull}</span><b className="good-text">{fullCount}</b></div>
        <div><span>{t.summaryShort}</span><b style={{ color: "#c62828" }}>{shelves.length - fullCount}</b></div>
      </div>

      <div className="shelf-grid">
        {shelves.map((shelf) => (
          <ShelfCard
            key={shelf.id}
            shelf={shelf}
            devices={devices}
            perms={perms}
            lang={lang}
            t={t}
            onSimulate={handleSimulate}
            onCalibrate={handleCalibrate}
            onScan={handleScan}
          />
        ))}
      </div>

      {/* Lịch sử mượn & biến động trên kệ */}
      <section className="panel">
        <div className="panel-head">
          <div>
            <h3>{t.historyTitle}</h3>
            <p>{t.historyDesc}</p>
          </div>
          <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
            <select className="filter-select" value={filter} onChange={(e) => setFilter(e.target.value)}>
              <option value="all">{t.filterAll}</option>
              {shelves.map((s) => <option key={s.id} value={s.id}>{label(s)}</option>)}
            </select>
            {EXPORT_ROLES.includes(role) && (
              <button
                type="button"
                className="secondary-btn"
                onClick={() => api.downloadCsv("shelf-logs").catch((err) => window.alert(err.message))}
              >
                <Download size={15} /> {translations[lang]?.common?.exportCsv || "CSV"}
              </button>
            )}
          </div>
        </div>

        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>{t.colTime}</th>
                <th>{t.colShelf}</th>
                <th>{t.colEvent}</th>
                <th>{t.colDevice}</th>
                <th>{t.colUser}</th>
                <th>{t.colWeight}</th>
                <th>{t.colSource}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((x) => (
                <tr key={x.id}>
                  <td><b>{x.time}</b><small>{x.date}</small></td>
                  <td><b>{translateLockerName(x.shelfName, lang)}</b></td>
                  <td><span className={`ev-pill ${x.eventType}`}>{eventLabel[x.eventType] || x.eventType}</span></td>
                  <td>
                    {x.deviceCode ? (
                      <>
                        <b style={{ whiteSpace: "normal", display: "block", maxWidth: "280px" }}>{deviceName(x.deviceCode, x.deviceName)}</b>
                        <small>{x.deviceCode}</small>
                      </>
                    ) : "—"}
                  </td>
                  <td>
                    {x.userName ? (<><b>{x.userName}</b>{x.className && <small>{x.className}</small>}</>) : "—"}
                  </td>
                  <td>
                    {x.weightG != null ? (
                      <>
                        <b>{fmtKg(x.weightG)}</b>
                        <small><span className={`w-dot ${x.complete ? "ok" : "bad"}`} />{x.complete ? t.statusFull : t.statusShort}</small>
                      </>
                    ) : "—"}
                  </td>
                  <td>{SOURCE_KEYS[x.source] ? t[SOURCE_KEYS[x.source]] : x.source || "—"}</td>
                </tr>
              ))}
              {!rows.length && (
                <tr>
                  <td colSpan={7} style={{ textAlign: "center", padding: "24px", color: "#8a98a8" }}>{t.noEvents}</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}
