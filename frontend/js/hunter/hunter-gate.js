/**
 * Hunter Role Gate (R26).
 *
 * Admits only users with role 'admin' or 'superuser' from /auth/me.
 * Any other role -> denial, and NO /api/hunter request is made.
 */

export function isAllowedRole(role) {
  return role === "admin" || role === "superuser";
}

export async function verifyHunterAccess(apiBase, authenticatedFetch, token) {
  if (!token) {
    return { allowed: false, reason: "signin" };
  }

  try {
    const res = await authenticatedFetch(`${apiBase}/auth/me`);
    if (!res.ok) {
      const isRejected = res.status === 401 || res.status === 403;
      return { allowed: false, reason: isRejected ? "signin" : "error" };
    }
    const user = await res.json();
    if (!isAllowedRole(user.role)) {
      return { allowed: false, reason: "denied", user };
    }
    return { allowed: true, user };
  } catch {
    return { allowed: false, reason: "error" };
  }
}

/**
 * Safe text renderer preventing XSS across all user-controlled text.
 */
export function setSafeText(element, text) {
  if (element) {
    element.textContent = text ?? "";
  }
}
