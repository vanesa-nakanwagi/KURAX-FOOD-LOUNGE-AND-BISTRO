import React from 'react';
import { Routes, Route, Navigate } from 'react-router-dom';
import AccountantLayout from '../Accountant/AccountantLayout';

export default function AccountantRoutes() {
  return (
    <Routes>
      <Route index element={<Navigate to="/accountant/dashboard" replace />} />
      <Route path=":section/*" element={<AccountantLayout />} />
      <Route path="*" element={<Navigate to="/accountant/dashboard" replace />} />
    </Routes>
  );
}