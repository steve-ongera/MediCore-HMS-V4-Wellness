import React from "react";
import ReactDOM from "react-dom/client";
import { BrowserRouter } from "react-router-dom";

import "./styles/main.css";
import "./styles/mobile.css";   // phone + tablet layout (must come after main.css)
import "./styles/device.css";   // device-aware rules (must come after mobile.css)
import "./styles/compact-override.css";

import App from "./App.jsx";
import { AuthProvider } from "./context/AuthContext.jsx";
import { ModulesProvider } from "./context/ModulesContext.jsx";
import { SidebarProvider } from "./context/SidebarContext.jsx";
import { ToastProvider } from "./context/ToastContext.jsx";
import { initDeviceDetection } from "./utils/device.js";

// Detect the device BEFORE the first render so the correct layout classes
// (device-mobile / device-tablet / device-desktop, is-touch, is-ios, ...)
// are already on <html> and there is no layout flash.
initDeviceDetection();

ReactDOM.createRoot(document.getElementById("root")).render(
  <React.StrictMode>
    <BrowserRouter>
      <AuthProvider>
        <ModulesProvider>
          <SidebarProvider>
            <ToastProvider>
              <App />
            </ToastProvider>
          </SidebarProvider>
        </ModulesProvider>
      </AuthProvider>
    </BrowserRouter>
  </React.StrictMode>
);