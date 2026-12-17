import { Navigate } from "react-router-dom";
import { getValidStaffSession } from "../utils/staffSession";

export default function StaffRoleGuard({ role, children }) {
  return getValidStaffSession(role)
    ? children
    : <Navigate to="/staff/login" replace />;
}
