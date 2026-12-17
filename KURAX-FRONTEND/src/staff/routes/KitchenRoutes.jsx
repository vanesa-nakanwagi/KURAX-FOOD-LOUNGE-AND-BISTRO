
import { Routes, Route, Navigate } from "react-router-dom";
import KitchenDisplay from "../Kitchen/KitchenDisplay";
import DepartmentHod from "../DepartmentHod";
import StaffRoleGuard from "./StaffRoleGuard";

export default function KitchenRoutes() {
  return (
    <Routes>
      <Route index element={<Navigate to="/kitchen/orders" replace />} />
      <Route
        path="orders"
        element={<StaffRoleGuard role="CHEF"><KitchenDisplay /></StaffRoleGuard>}
      />
      <Route
        path="hod/*"
        element={<StaffRoleGuard role="KITCHEN_HOD"><DepartmentHod department="kitchen" /></StaffRoleGuard>}
      />
      <Route path="*" element={<Navigate to="/kitchen/orders" replace />} />
    </Routes>
  );
}