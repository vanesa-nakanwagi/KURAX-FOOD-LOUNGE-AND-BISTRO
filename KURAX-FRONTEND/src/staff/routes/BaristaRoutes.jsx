import React from "react";
import { Routes, Route, Navigate } from "react-router-dom";
import BaristaDisplay from "../Barista/BaristaDisplay";
import DepartmentHod from "../DepartmentHod";
import StaffRoleGuard from "./StaffRoleGuard";

export default function BaristaRoutes() {
  return (
    <Routes>
      <Route index element={<Navigate to="/barista/orders" replace />} />
      <Route
        path="orders"
        element={<StaffRoleGuard role="BARISTA"><BaristaDisplay /></StaffRoleGuard>}
      />
      <Route
        path="hod/*"
        element={<StaffRoleGuard role="BARISTA_HOD"><DepartmentHod department="barista" /></StaffRoleGuard>}
      />
      <Route path="*" element={<Navigate to="/barista/orders" replace />} />
    </Routes>
  );
}