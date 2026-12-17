import { Routes, Route, Navigate } from "react-router-dom";
import SupervisorLayout from "../Supervisor/components/SupervisorLayout";

export default function SupervisorRoutes() {
  return (
    <Routes>
      <Route element={<SupervisorLayout />}>
        <Route index element={<Navigate to="/supervisor/take-order" replace />} />
        <Route path="new-order" element={<Navigate to="/supervisor/take-order" replace />} />
        <Route path="history" element={<Navigate to="/supervisor/manage-order" replace />} />
        <Route path="take-order" />
        <Route path="manage-order" />
        <Route path="manage-table" />
        <Route path="view-order-status" />
        <Route path="staff-targets" />
        <Route path="staff-performance" />
        <Route path="shisha-sales" />
        <Route path="*" element={<Navigate to="/supervisor/take-order" replace />} />
      </Route>
    </Routes>
  );
}