import { Routes, Route, Navigate, useLocation, useOutletContext } from "react-router-dom";
import WaiterLayout from "../waiter/components/WaiterLayout";
import NewOrder from "../waiter/components/NewOrder";
import PerformanceDashboard from "../waiter/components/PerformanceDashboard";
import ManageTables from "../waiter/components/ManageTables";

function TakeOrderRoute() {
  const { selectedTableData, onClearSelection } = useOutletContext();
  return <NewOrder preSelectedTable={selectedTableData} onClearSelection={onClearSelection} />;
}

function ManageTablesRoute() {
  const { onEditTable, focusOrderId } = useOutletContext();
  return <ManageTables onEditTable={onEditTable} focusOrderId={focusOrderId} />;
}

function PerformanceHubRoute() {
  const { onEditTable } = useOutletContext();
  return <PerformanceDashboard onAddItems={onEditTable} />;
}

function WaiterIndexRoute() {
  const location = useLocation();
  const destination = new URLSearchParams(location.search).has("order")
    ? `/waiter/manage-table${location.search}`
    : `/waiter/take-order${location.search}`;
  return <Navigate to={destination} replace />;
}

export default function WaiterRoutes() {
  return (
    <Routes>
      <Route element={<WaiterLayout />}>
        <Route index element={<WaiterIndexRoute />} />
        <Route path="take-order" element={<TakeOrderRoute />} />
        <Route path="performance-hub" element={<PerformanceHubRoute />} />
        <Route path="manage-table" element={<ManageTablesRoute />} />
        <Route path="*" element={<Navigate to="/waiter/take-order" replace />} />
      </Route>
    </Routes>
  );
}