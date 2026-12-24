import React from "react";
import ReactDOM from "react-dom/client";
import { BrowserRouter, useLocation } from "react-router-dom";
import App from "./App";
import "./index.css";

import { CartProvider } from "./customer/components/context/CartContext";
import { ThemeProvider } from "./customer/components/context/ThemeContext";
import { DataProvider } from './customer/components/context/DataContext';

window.addEventListener("beforeinstallprompt", event => event.preventDefault());

function RouteDataProvider({ children }) {
  const { pathname } = useLocation();
  return (
    <DataProvider skipInitialLoad={pathname.startsWith('/staff/login')}>
      {children}
    </DataProvider>
  );
}

ReactDOM.createRoot(document.getElementById("root")).render(
  <React.StrictMode>
    <ThemeProvider>
      <BrowserRouter>
        <CartProvider>
          <RouteDataProvider>
            <App />
          </RouteDataProvider>
        </CartProvider>
      </BrowserRouter>
    </ThemeProvider>
  </React.StrictMode>
);
