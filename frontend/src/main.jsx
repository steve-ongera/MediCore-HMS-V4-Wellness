import React from "react";
import ReactDOM from "react-dom/client";
import { BrowserRouter } from "react-router-dom";

import "./styles/main.css";

import App from "./App.jsx";
import { AuthProvider } from "./context/AuthContext.jsx";
import { ModulesProvider } from "./context/ModulesContext.jsx";
import { SidebarProvider } from "./context/SidebarContext.jsx";
import { ToastProvider } from "./context/ToastContext.jsx";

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