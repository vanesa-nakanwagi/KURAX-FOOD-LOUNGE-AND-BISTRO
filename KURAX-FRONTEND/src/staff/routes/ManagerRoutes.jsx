import { Routes, Route, Navigate } from "react-router-dom";
import ManagerLayout from "../Manager/components/ManagerLayout";

export default function ManagerRoutes() {
  return (
    <Routes>
      <Route element={<ManagerLayout />}>
        <Route index element={<Navigate to="/staff/manager/dashboard" replace />} />
        <Route path="new-order" element={<Navigate to="/staff/manager/take-order" replace />} />
        <Route path="history" element={<Navigate to="/staff/manager/performance-hub" replace />} />
        <Route path="dashboard" />
        <Route path="take-order" />
        <Route path="performance-hub" />
        <Route path="manage-table" />
        <Route path="live-audit" />
        <Route path="all-floor" />
        <Route path="order-status" />
        <Route path="payment-reconciliation" />
        <Route path="staff-performance" />
        <Route path="department-reports" />
        <Route path="complimentary-items" />
        <Route path="shisha-sales" />
        <Route path="audit-trail" />
        <Route path="*" element={<Navigate to="/staff/manager/dashboard" replace />} />
      </Route>
    </Routes>
  );
}