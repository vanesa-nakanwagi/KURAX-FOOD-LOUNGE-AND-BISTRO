import React from 'react';
import { Routes, Route, Navigate, useLocation } from 'react-router-dom';
import DirectorDashboard from '../Director/directorDashboard';

function DirectorIndexRedirect() {
  const { search } = useLocation();
  const legacyTab = new URLSearchParams(search).get('tab')?.toUpperCase();
  return (
    <Navigate
      to={legacyTab === 'STAFF' ? '/director/staff' : '/director/dashboard'}
      replace
    />
  );
}

const DirectorRoutes = () => {
  return (
    <Routes>
      <Route index element={<DirectorIndexRedirect />} />
      <Route path=":section" element={<DirectorDashboard />} />
      <Route path="*" element={<Navigate to="/director/dashboard" replace />} />
    </Routes>
  );
};

export default DirectorRoutes;