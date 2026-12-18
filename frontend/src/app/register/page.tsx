"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Loader2, UserPlus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { AuthLayout, Field, FormError, OAuthButtons, PasswordField, useOAuthError } from "@/components/app/auth-layout";
import { api, ApiError } from "@/lib/client/api";
import { validateRegistration } from "@/lib/client/registration";

export default function RegisterPage() {
  const router = useRouter();
  const [name, setName] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [touched, setTouched] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const oauthError = useOAuthError();

  const errs = validateRegistration({ name, username, password, confirm });
  const show = (k: keyof typeof errs) => (touched ? errs[k] : null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setTouched(true);
    if (Object.values(errs).some(Boolean)) return;
    setBusy(true);
    setError(null);
    try {
      await api("/api/auth/register", { body: { display_name: name.trim(), username: username.trim().toLowerCase(), password } });
      // Embed the copied company documents in the background so knowledge search works; failures are shown on the Knowledge page.
      void fetch("/api/knowledge/index", { method: "POST" }).catch(() => undefined);
      router.replace("/dashboard");
      router.refresh();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Registration failed. Check that the application is running.");
      setBusy(false);
    }
  }

  return (
    <AuthLayout title="Create your account" subtitle="Register with your name, then you are signed in straight away.">
      <OAuthButtons />
      <form onSubmit={submit} noValidate className="mt-4 space-y-4">
        <Field id="name" label="Full name" value={name} onChange={setName} error={show("name")} autoComplete="name" autoFocus />
        <Field id="username" label="Username" value={username} onChange={(v) => setUsername(v.toLowerCase())} error={show("username")}
          hint="Lowercase, e.g. sara.khan" autoComplete="username" />
        <PasswordField id="password" label="Password" value={password} onChange={setPassword} error={show("password")}
          hint="At least 8 characters" autoComplete="new-password" />
        <PasswordField id="confirm" label="Confirm password" value={confirm} onChange={setConfirm} error={show("confirm")} autoComplete="new-password" />
        <FormError error={error ?? oauthError} />
        <Button type="submit" className="h-11 w-full text-sm" disabled={busy}>
          {busy ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <UserPlus className="size-4" aria-hidden />}
          {busy ? "Creating account…" : "Create account"}
        </Button>
      </form>
      <p className="mt-6 text-center text-sm text-muted-foreground">
        Already have an account?{" "}
        <Link href="/login" className="font-medium text-primary underline-offset-4 hover:underline">
          Sign in
        </Link>
      </p>
      <p className="mt-4 text-center text-xs text-muted-foreground">
        Your data is private to your account. The company policy documents are added to your knowledge base.
      </p>
    </AuthLayout>
  );
}
