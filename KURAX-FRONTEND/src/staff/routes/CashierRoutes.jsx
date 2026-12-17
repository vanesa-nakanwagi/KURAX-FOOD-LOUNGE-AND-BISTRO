import { Routes, Route, Navigate } from "react-router-dom";
import CashierDashboard from "../cashier/cashierDashboard"; 

export default function CashierRoutes() {
  return (
    <Routes>
      <Route index element={<Navigate to="/cashier/collection" replace />} />
      <Route path=":section/*" element={<CashierDashboard />} />
      <Route path="*" element={<Navigate to="/cashier/collection" replace />} />
    </Routes>
  );
}