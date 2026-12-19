"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { useTheme } from "next-themes";
import { motion } from "framer-motion";
import {
  BookOpen, Bot, Brain, CalendarDays, ChevronsLeft, ChevronsRight, Clock, FlaskConical, History, LayoutDashboard, ListChecks,
  LogOut, Mail, Menu, Moon, Settings, Sparkles, Sun, Users,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { cn } from "@/lib/utils";
import { api, fmtDateTime } from "@/lib/client/api";
import type { Me } from "@/lib/client/types";
import { HelpBot } from "@/components/app/help-bot";

const MeContext = createContext<Me | null>(null);
export function useMe(): Me {
  const me = useContext(MeContext);
  if (!me) throw new Error("useMe outside AppShell");
  return me;
}

const NAV = [
  { href: "/dashboard", label: "Dashboard", icon: LayoutDashboard },
  { href: "/assistant", label: "AI Assistant", icon: Bot },
  { href: "/conversations", label: "Conversations", icon: History },
  { href: "/contacts", label: "Contacts", icon: Users },
  { href: "/calendar", label: "Calendar & Meetings", icon: CalendarDays },
  { href: "/tasks", label: "Tasks & Reminders", icon: ListChecks },
  { href: "/drafts", label: "Email Drafts", icon: Mail },
  { href: "/knowledge", label: "Knowledge Base", icon: BookOpen },
  { href: "/memory", label: "Memory", icon: Brain },
  { href: "/settings", label: "Settings", icon: Settings },
];

export function ProviderBadge({ ai }: { ai: Me["ai"] }) {
  return (
    <span
      title={ai.reason}
      className={cn(
        "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium",
        ai.live ? "border-success/30 bg-success/10 text-foreground" : "border-destructive/40 bg-destructive/10 text-destructive",
      )}
    >
      <span className={cn("size-1.5 rounded-full", ai.live ? "bg-success" : "bg-destructive")} aria-hidden />
      {ai.live ? `${ai.provider} · ${ai.model}` : "MOCK — no live AI"}
    </span>
  );
}

function Brand({ compact }: { compact?: boolean }) {
  return (
    <div className="flex items-center gap-2.5">
      <div className="bg-brand flex size-8 shrink-0 items-center justify-center rounded-lg text-white shadow-soft">
        <Sparkles className="size-4" aria-hidden />
      </div>
      {!compact && (
        <div className="leading-tight">
          <p className="text-sm font-semibold tracking-tight">Axis Assistant</p>
          <p className="text-[11px] text-muted-foreground">AI operations workspace</p>
        </div>
      )}
    </div>
  );
}

function Nav({ me, compact, onNavigate, layoutId }: { me: Me; compact?: boolean; onNavigate?: () => void; layoutId: string }) {
  const pathname = usePathname();
  const items = me.dev_tools_enabled && me.user.role === "admin" ? [...NAV, { href: "/dev", label: "Dev: Eval & Failures", icon: FlaskConical }] : NAV;
  return (
    <nav aria-label="Main" className="flex flex-col gap-0.5 p-2">
      {items.map((it) => {
        const active = pathname === it.href || pathname.startsWith(it.href + "/");
        return (
          <Link
            key={it.href}
            href={it.href}
            onClick={onNavigate}
            aria-current={active ? "page" : undefined}
            title={compact ? it.label : undefined}
            className={cn(
              "group relative flex h-9 items-center gap-3 rounded-lg px-3 text-sm outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring",
              compact && "justify-center px-0",
              active ? "font-medium text-sidebar-accent-foreground" : "text-sidebar-foreground/75 hover:bg-sidebar-accent/60 hover:text-sidebar-foreground",
            )}
          >
            {active && (
              <motion.span
                layoutId={layoutId}
                className="absolute inset-0 rounded-lg bg-sidebar-accent"
                transition={{ type: "spring", stiffness: 500, damping: 40 }}
                aria-hidden
              />
            )}
            {active && !compact && <span className="absolute left-0 top-2 bottom-2 w-0.5 rounded-full bg-sidebar-primary" aria-hidden />}
            <it.icon className="relative size-4 shrink-0" aria-hidden />
            {compact ? <span className="sr-only">{it.label}</span> : <span className="relative truncate">{it.label}</span>}
          </Link>
        );
      })}
    </nav>
  );
}

function initials(name: string) {
  return name.split(/\s+/).map((p) => p[0]).slice(0, 2).join("").toUpperCase();
}

export function AppShell({ me, children }: { me: Me; children: ReactNode }) {
  const router = useRouter();
  const { resolvedTheme, setTheme } = useTheme();
  const [open, setOpen] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  // The theme is only known in the browser; render theme-dependent UI after hydration to avoid a mismatch.
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    // Restore the user's sidebar choice after hydration (not available during server render).
    if (localStorage.getItem("axis.sidebar") === "collapsed") setCollapsed(true); // eslint-disable-line react-hooks/set-state-in-effect
    setMounted(true);
  }, []);

  function toggleCollapsed() {
    setCollapsed((c) => {
      localStorage.setItem("axis.sidebar", c ? "expanded" : "collapsed");
      return !c;
    });
  }

  function toggleTheme() {
    const root = document.documentElement;
    root.classList.add("theme-transition");
    setTheme(resolvedTheme === "dark" ? "light" : "dark");
    window.setTimeout(() => root.classList.remove("theme-transition"), 260);
  }

  async function logout() {
    await api("/api/auth/logout", { method: "POST" }).catch(() => undefined);
    router.replace("/login");
    router.refresh();
  }

  return (
    <MeContext.Provider value={me}>
      <div className="flex h-screen overflow-hidden bg-background">
        <motion.aside
          initial={false}
          animate={{ width: collapsed ? 68 : 248 }}
          transition={{ type: "spring", stiffness: 380, damping: 38 }}
          className="hidden shrink-0 flex-col overflow-hidden border-r bg-sidebar md:flex"
        >
          <div className={cn("flex h-14 items-center border-b px-4", collapsed && "justify-center px-0")}>
            <Brand compact={collapsed} />
          </div>
          <div className="flex-1 overflow-y-auto overflow-x-hidden">
            <Nav me={me} compact={collapsed} layoutId="nav-active-desktop" />
          </div>
          <div className={cn("border-t p-3", collapsed && "px-2")}>
            <div className={cn("flex items-center gap-2.5", collapsed && "justify-center")}>
              <div className="flex size-8 shrink-0 items-center justify-center rounded-full bg-primary/15 text-xs font-semibold text-primary" aria-hidden>
                {initials(me.user.display_name)}
              </div>
              {!collapsed && (
                <div className="min-w-0 text-xs leading-tight">
                  <p className="truncate font-medium">{me.user.display_name}</p>
                  <p className="text-muted-foreground">{me.user.role === "admin" ? "Administrator" : "Member"}</p>
                </div>
              )}
            </div>
            <Button
              variant="ghost"
              size="sm"
              onClick={toggleCollapsed}
              aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
              aria-expanded={!collapsed}
              className={cn("mt-2 w-full text-muted-foreground", collapsed ? "px-0" : "justify-start")}
            >
              {collapsed ? <ChevronsRight className="size-4" aria-hidden /> : <><ChevronsLeft className="size-4" aria-hidden /> Collapse</>}
            </Button>
          </div>
        </motion.aside>

        <Sheet open={open} onOpenChange={setOpen}>
          <SheetContent side="left" className="w-72 bg-sidebar p-0">
            <SheetTitle className="border-b p-4">
              <Brand />
            </SheetTitle>
            <Nav me={me} onNavigate={() => setOpen(false)} layoutId="nav-active-mobile" />
          </SheetContent>
        </Sheet>

        <div className="flex min-w-0 flex-1 flex-col">
          <header className="flex h-14 shrink-0 items-center gap-2 border-b bg-background/80 px-3 backdrop-blur md:px-5">
            <Button variant="ghost" size="icon" className="md:hidden" aria-label="Open navigation" onClick={() => setOpen(true)}>
              <Menu className="size-5" />
            </Button>
            <ProviderBadge ai={me.ai} />
            <span
              className="hidden items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs text-muted-foreground sm:inline-flex"
              title={`Clock mode: ${me.clock.mode}`}
            >
              <Clock className="size-3" aria-hidden />
              {me.clock.mode === "demo_reference_clock" ? "Demo time · " : ""}
              {fmtDateTime(me.clock.now, me.clock.timezone)}
            </span>
            <div className="ml-auto flex items-center gap-1">
              <Button variant="ghost" size="icon" aria-label="Toggle dark mode" onClick={toggleTheme}>
                {mounted ? (
                  <motion.span key={resolvedTheme} initial={{ rotate: -45, opacity: 0 }} animate={{ rotate: 0, opacity: 1 }} className="flex">
                    {resolvedTheme === "dark" ? <Sun className="size-4" /> : <Moon className="size-4" />}
                  </motion.span>
                ) : (
                  <span className="size-4" aria-hidden />
                )}
              </Button>
              <Button variant="ghost" size="sm" onClick={logout}>
                <LogOut className="size-4" aria-hidden /> Sign out
              </Button>
            </div>
          </header>
          <main className="min-h-0 flex-1 overflow-y-auto">{children}</main>
        </div>
      </div>
      <HelpBot firstName={me.user.display_name.split(/\s+/)[0] || me.user.display_name} />
    </MeContext.Provider>
  );
}

export function PageHeader({ title, description, actions, icon: Icon }: { title: string; description?: string; actions?: ReactNode; icon?: typeof Bot }) {
  return (
    <div className="mb-6 flex flex-wrap items-end justify-between gap-3">
      <div className="flex items-start gap-3">
        {Icon && (
          <span className="mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
            <Icon className="size-[18px]" aria-hidden />
          </span>
        )}
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
          {description && <p className="mt-1 max-w-2xl text-sm text-muted-foreground">{description}</p>}
        </div>
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}
