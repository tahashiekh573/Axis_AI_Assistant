"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { CheckCircle2, Loader2, LockKeyhole } from "lucide-react";
import { Button } from "@/components/ui/button";
import { AuthLayout, Field, FormError, PasswordField, useOAuthError } from "@/components/app/auth-layout";
import { api, ApiError } from "@/lib/client/api";

export default function LoginPage() {
  const router = useRouter();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [touched, setTouched] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const oauthError = useOAuthError();
  const [registered, setRegistered] = useState<string | null>(null);

  // Coming from "Create account": show a success notice and fill in the new username.
  useEffect(() => {
    const u = new URLSearchParams(window.location.search).get("registered");
    if (!u) return;
    /* eslint-disable react-hooks/set-state-in-effect */
    setRegistered(u);
    setUsername(u);
    /* eslint-enable react-hooks/set-state-in-effect */
    document.getElementById("password")?.focus();
  }, []);

  const userError = touched && !username.trim() ? "Enter your username." : null;
  const passError = touched && !password ? "Enter your password." : null;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setTouched(true);
    if (!username.trim() || !password) return;
    setBusy(true);
    setError(null);
    try {
      await api("/api/auth/login", { body: { username: username.trim(), password } });
      router.replace("/dashboard");
      router.refresh();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Sign-in failed. Check that the application is running.");
      setBusy(false);
    }
  }

  return (
    <AuthLayout title="Sign in" subtitle="Sign in with your username, or one of the synthetic demo accounts.">
      {registered && (
        <div role="status" className="mt-6 flex items-start gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-3 text-sm text-emerald-700 dark:text-emerald-300">
          <CheckCircle2 className="mt-0.5 size-4 shrink-0" aria-hidden />
          <span>Account created for <b>{registered}</b>. Sign in with your new password.</span>
        </div>
      )}
      <form onSubmit={submit} noValidate className={registered ? "mt-5 space-y-5" : "mt-8 space-y-5"}>
        <Field id="username" label="Username" value={username} onChange={setUsername} error={userError} autoComplete="username" autoFocus={!registered} />
        <PasswordField id="password" label="Password" value={password} onChange={setPassword} error={passError} autoComplete="current-password" />
        <FormError error={error ?? oauthError} />
        <Button type="submit" className="h-11 w-full text-sm" disabled={busy}>
          {busy ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <LockKeyhole className="size-4" aria-hidden />}
          {busy ? "Signing in…" : "Sign in"}
        </Button>
      </form>

      <p className="mt-6 text-center text-sm text-muted-foreground">
        New here?{" "}
        <Link href="/register" className="font-medium text-primary underline-offset-4 hover:underline">
          Create an account
        </Link>
      </p>

      <div className="mt-6 rounded-lg border bg-muted/50 p-3 text-xs leading-relaxed text-muted-foreground">
        Demo logins: <code className="font-mono text-foreground">user-a</code> / <code className="font-mono text-foreground">amina123</code>{" "}
        (Amina, admin) or <code className="font-mono text-foreground">user-b</code> / <code className="font-mono text-foreground">bilal123</code> (Bilal).
        Synthetic accounts, set in <code className="font-mono">.env</code>.
      </div>
    </AuthLayout>
  );
}
