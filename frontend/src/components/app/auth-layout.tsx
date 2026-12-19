"use client";

import { useEffect, useState, type ReactNode } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { AlertCircle, CalendarCheck, Eye, EyeOff, ShieldCheck, Sparkles } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { EASE } from "@/components/app/motion";

const POINTS = [
  { icon: Sparkles, text: "Understands multi-step requests and asks when details are missing" },
  { icon: CalendarCheck, text: "Calendar changes wait for your explicit approval" },
  { icon: ShieldCheck, text: "Every action is authorised and isolated per user on the server" },
];

/** Split layout shared by the sign-in and sign-up pages: brand panel + form column. */
export function AuthLayout({ title, subtitle, children }: { title: string; subtitle: string; children: ReactNode }) {
  return (
    <main className="relative grid min-h-screen overflow-hidden bg-background lg:grid-cols-[1.1fr_1fr]">
      <section className="relative hidden overflow-hidden bg-[oklch(0.2_0.05_265)] text-white lg:flex lg:flex-col lg:justify-between lg:p-12">
        <div aria-hidden className="pointer-events-none absolute inset-0">
          <div className="animate-drift absolute -left-24 -top-24 size-[28rem] rounded-full bg-[oklch(0.55_0.22_275/0.45)] blur-3xl" />
          <div className="animate-drift absolute -bottom-32 right-[-6rem] size-[30rem] rounded-full bg-[oklch(0.7_0.14_210/0.35)] blur-3xl [animation-delay:-9s]" />
          <div className="absolute inset-0 bg-[radial-gradient(oklch(1_0_0/0.06)_1px,transparent_1px)] [background-size:22px_22px]" />
        </div>
        <div className="relative flex items-center gap-3">
          <div className="bg-brand flex size-10 items-center justify-center rounded-xl shadow-lg">
            <Sparkles className="size-5" aria-hidden />
          </div>
          <div>
            <p className="text-lg font-semibold tracking-tight">Axis AI Assistant</p>
            <p className="text-xs text-white/60">Axis Cyber Technologies · AI Engineering assessment</p>
          </div>
        </div>
        <div className="relative max-w-md">
          <motion.h1
            initial={{ opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.5, ease: EASE }}
            className="text-4xl font-semibold leading-tight tracking-tight"
          >
            Your contacts, meetings and policies, handled by an assistant that asks before it acts.
          </motion.h1>
          <ul className="mt-8 space-y-4">
            {POINTS.map((p, i) => (
              <motion.li
                key={p.text}
                initial={{ opacity: 0, x: -10 }}
                animate={{ opacity: 1, x: 0 }}
                transition={{ duration: 0.4, ease: EASE, delay: 0.15 + i * 0.08 }}
                className="flex items-start gap-3 text-sm text-white/80"
              >
                <span className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-lg bg-white/10 ring-1 ring-white/15">
                  <p.icon className="size-4" aria-hidden />
                </span>
                {p.text}
              </motion.li>
            ))}
          </ul>
        </div>
        <p className="relative text-xs text-white/50">Synthetic data only. No real accounts, calendars or e-mail are connected.</p>
      </section>

      <section className="relative flex items-center justify-center p-6 sm:p-10">
        <div aria-hidden className="pointer-events-none absolute inset-0 lg:hidden">
          <div className="animate-drift absolute -top-32 left-1/2 size-96 -translate-x-1/2 rounded-full bg-primary/15 blur-3xl" />
        </div>
        <motion.div
          initial={{ opacity: 0, y: 14 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.4, ease: EASE }}
          className="relative w-full max-w-sm"
        >
          <div className="mb-8 lg:hidden">
            <div className="bg-brand mb-3 flex size-11 items-center justify-center rounded-xl text-white shadow-soft">
              <Sparkles className="size-5" aria-hidden />
            </div>
            <p className="text-lg font-semibold">Axis AI Assistant</p>
          </div>
          <h2 className="text-2xl font-semibold tracking-tight">{title}</h2>
          <p className="mt-1 text-sm text-muted-foreground">{subtitle}</p>
          {children}
        </motion.div>
      </section>
    </main>
  );
}

/** Labelled text field with an inline error message. */
export function Field({
  id, label, value, onChange, error, hint, autoComplete, autoFocus, type = "text",
}: {
  id: string; label: string; value: string; onChange: (v: string) => void; error?: string | null; hint?: string;
  autoComplete?: string; autoFocus?: boolean; type?: string;
}) {
  const describedBy = error ? `${id}-error` : hint ? `${id}-hint` : undefined;
  return (
    <div className="space-y-2">
      <Label htmlFor={id}>{label}</Label>
      <Input id={id} type={type} autoComplete={autoComplete} autoFocus={autoFocus} value={value} onChange={(e) => onChange(e.target.value)}
        aria-invalid={!!error} aria-describedby={describedBy} className="h-11" />
      {error ? <p id={`${id}-error`} className="text-xs text-destructive">{error}</p> : hint ? <p id={`${id}-hint`} className="text-xs text-muted-foreground">{hint}</p> : null}
    </div>
  );
}

/** Password field with a show/hide toggle. */
export function PasswordField({
  id, label, value, onChange, error, hint, autoComplete,
}: { id: string; label: string; value: string; onChange: (v: string) => void; error?: string | null; hint?: string; autoComplete: string }) {
  const [show, setShow] = useState(false);
  const describedBy = error ? `${id}-error` : hint ? `${id}-hint` : undefined;
  return (
    <div className="space-y-2">
      <Label htmlFor={id}>{label}</Label>
      <div className="relative">
        <Input id={id} type={show ? "text" : "password"} autoComplete={autoComplete} value={value} onChange={(e) => onChange(e.target.value)}
          aria-invalid={!!error} aria-describedby={describedBy} className="h-11 pr-11" />
        <button
          type="button"
          onClick={() => setShow((v) => !v)}
          aria-pressed={show}
          aria-controls={id}
          className="absolute inset-y-0 right-0 flex w-11 items-center justify-center rounded-r-md text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {show ? <EyeOff className="size-4" aria-hidden /> : <Eye className="size-4" aria-hidden />}
          <span className="sr-only">{show ? "Hide characters" : "Reveal characters"}</span>
        </button>
      </div>
      {error ? <p id={`${id}-error`} className="text-xs text-destructive">{error}</p> : hint ? <p id={`${id}-hint`} className="text-xs text-muted-foreground">{hint}</p> : null}
    </div>
  );
}

export function FormError({ error }: { error: string | null }) {
  return (
    <AnimatePresence>
      {error && (
        <motion.div
          role="alert"
          initial={{ opacity: 0, y: -4 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0 }}
          className="flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2.5 text-sm text-destructive"
        >
          <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden />
          {error}
        </motion.div>
      )}
    </AnimatePresence>
  );
}

const OAUTH_ERRORS: Record<string, string> = {
  oauth_not_configured: "That sign-in option is not configured on this server yet.",
  oauth_cancelled: "Sign-in was cancelled.",
  oauth_state: "The sign-in session expired or was invalid. Please try again.",
  oauth_failed: "Sign-in with that account failed. Please try again.",
  registration_disabled: "New accounts are not allowed on this server.",
};

/** Error message passed back in ?error= (e.g. after a sign-in redirect). */
export function useOAuthError(): string | null {
  const [msg, setMsg] = useState<string | null>(null);
  useEffect(() => {
    const code = new URLSearchParams(window.location.search).get("error");
    if (code) setMsg(OAUTH_ERRORS[code] ?? "Sign-in failed."); // eslint-disable-line react-hooks/set-state-in-effect
  }, []);
  return msg;
}
