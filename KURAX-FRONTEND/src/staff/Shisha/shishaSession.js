import { getValidStaffSession } from '../utils/staffSession.js';

const SHISHA_SESSION_KEY = 'kurax_shisha_session';
const SHISHA_ROLES = new Set(['SHISHA_HOD', 'SHISHA_WAITER', 'SHISHA_CHEF']);

export function readShishaSession() {
  const session = getValidStaffSession(undefined, SHISHA_SESSION_KEY);
  const role = String(session?.role || '').toUpperCase();

  if (!session || !SHISHA_ROLES.has(role)) return null;

  return { ...session, scope: 'shisha' };
}
