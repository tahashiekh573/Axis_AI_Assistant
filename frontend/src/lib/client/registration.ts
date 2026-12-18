/** Client-side registration checks. They mirror the server rules in backend/app/api/auth.py, which validates again. */
const USERNAME_RE = /^[a-z0-9][a-z0-9._-]{2,31}$/;

export function validateRegistration(v: { name: string; username: string; password: string; confirm: string }) {
  const name = v.name.trim().replace(/\s+/g, " ");
  const username = v.username.trim().toLowerCase();
  return {
    name: name.length < 2 ? "Enter your name." : null,
    username: !USERNAME_RE.test(username) ? "3–32 characters: lowercase letters, digits, '.', '_' or '-'." : null,
    password:
      v.password.length < 8
        ? "Use at least 8 characters."
        : new Set(v.password).size < 4 || [username, name.toLowerCase()].includes(v.password.trim().toLowerCase())
          ? "Choose a stronger password (not your name or username)."
          : null,
    confirm: v.confirm !== v.password ? "Passwords do not match." : null,
  };
}

