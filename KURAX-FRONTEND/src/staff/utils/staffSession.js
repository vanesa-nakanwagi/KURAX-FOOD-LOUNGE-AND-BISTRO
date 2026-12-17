export function getValidWaiterSession() {
  try {
    const session = JSON.parse(localStorage.getItem("kurax_user") || "null");
    if (
      !session ||
      String(session.role || "").trim().toUpperCase() !== "WAITER" ||
      session.id == null ||
      typeof session.token !== "string"
    ) {
      return null;
    }

    const encodedPayload = session.token.split(".")[1];
    if (!encodedPayload) return null;

    const base64 = encodedPayload.replace(/-/g, "+").replace(/_/g, "/");
    const claims = JSON.parse(
      window.atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, "="))
    );
    const expiresAt = Number(claims.exp) * 1000;
    return Number.isFinite(expiresAt) && expiresAt > Date.now() ? session : null;
  } catch {
    return null;
  }
}
