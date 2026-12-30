import React, { useState, useMemo, useEffect } from "react";
import { Navigate, Outlet, useLocation, useNavigate } from "react-router-dom";
import Sidebar from "./Sidebar";
import { useTheme } from "../../../customer/components/context/ThemeContext";
import { useData } from "../../../customer/components/context/DataContext";
import { getValidWaiterSession } from "../../utils/staffSession";


export default function WaiterLayout() {
  const navigate = useNavigate();
  const location = useLocation();
  const { theme } = useTheme();
  const { setCurrentUser } = useData() || {};
  const orderToOpen = new URLSearchParams(location.search).get("order");

  const savedUser = useMemo(() => getValidWaiterSession(), []);

  const [selectedTableData, setSelectedTableData] = useState(null);

  useEffect(() => {
    if (savedUser && orderToOpen && location.pathname !== "/waiter/manage-table") {
      navigate(`/waiter/manage-table${location.search}`, { replace: true });
    }
  }, [location.pathname, location.search, navigate, orderToOpen, savedUser]);

  useEffect(() => {
    if (!savedUser) return;
    if (!location.state?.tableName) return;

    setSelectedTableData({
      name: location.state.tableName,
      items: Array.isArray(location.state.items) ? location.state.items : [],
    });
    navigate(`${location.pathname}${location.search}`, {
      replace: true,
      state: { ...location.state, tableName: undefined, openSidebar: false },
    });
  }, [location.key, location.pathname, location.search, location.state, navigate, savedUser]);

  const confirmLogout = () => {
    localStorage.removeItem("kurax_user");
    localStorage.removeItem("user");
    setCurrentUser(null);
    navigate("/staff/login", { replace: true });
  };

  const handleEditTable = (tableInfo) => {
    setSelectedTableData(tableInfo);
    navigate("/waiter/take-order");
  };

  if (!savedUser) return <Navigate to="/staff/login" replace />;

  return (
    <div className={`flex h-dvh min-h-0 w-full font-[Outfit] overflow-hidden ${
      theme === "dark" ? "bg-black text-slate-100" : "bg-zinc-50 text-zinc-900"
    }`}>
      <Sidebar onLogout={confirmLogout} openMenuRequest={location.state?.openSidebar ? 1 : 0} />

      <div className="flex-1 flex flex-col min-w-0 min-h-0 overflow-hidden">
        <main className="flex-1 min-h-0 overflow-y-auto custom-scrollbar">
          <Outlet context={{
            selectedTableData,
            onClearSelection: () => setSelectedTableData(null),
            onEditTable: handleEditTable,
            focusOrderId: orderToOpen,
          }} />
        </main>
      </div>
    </div>
  );
}