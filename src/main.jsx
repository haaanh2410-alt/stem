import React from "react";
import { createRoot } from "react-dom/client";
import App from "./App.jsx";
import "./style.css";
import "./responsive.css"; // lớp giao diện đáp ứng: điện thoại, máy tính bảng, laptop

createRoot(document.getElementById("root")).render(
  <React.StrictMode><App /></React.StrictMode>
);