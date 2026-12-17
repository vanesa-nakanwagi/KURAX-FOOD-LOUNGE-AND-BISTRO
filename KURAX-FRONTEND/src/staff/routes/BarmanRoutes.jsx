import React from "react";
import { Routes, Route, Navigate } from "react-router-dom";
import BarmanDisplay from "../Barman/BarmanDisplay";
import DepartmentHod from "../DepartmentHod";
import StaffRoleGuard from "./StaffRoleGuard";

export default function BarmanRoutes() {
  return (
    <Routes>
      <Route index element={<Navigate to="/barman/orders" replace />} />
      <Route
        path="orders"
        element={<StaffRoleGuard role="BARMAN"><BarmanDisplay /></StaffRoleGuard>}
      />
      <Route
        path="hod/*"
        element={<StaffRoleGuard role="BAR_HOD"><DepartmentHod department="bar" /></StaffRoleGuard>}
      />
      <Route path="*" element={<Navigate to="/barman/orders" replace />} />
    </Routes>
  );
}