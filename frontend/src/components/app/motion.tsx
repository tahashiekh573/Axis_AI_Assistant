"use client";

/**
 * Shared motion primitives. Every animation uses transform/opacity only, respects the user's
 * prefers-reduced-motion setting (MotionConfig reducedMotion="user") and never represents
 * progress that the application has not actually reported.
 */
import { MotionConfig, motion, type HTMLMotionProps } from "framer-motion";
import type { ReactNode } from "react";

export const EASE = [0.22, 1, 0.36, 1] as const;

export function MotionProvider({ children }: { children: ReactNode }) {
  return (
    <MotionConfig reducedMotion="user" transition={{ duration: 0.25, ease: EASE }}>
      {children}
    </MotionConfig>
  );
}

/** Fades and lifts content in once when it mounts. */
export function FadeIn({ delay = 0, y = 8, ...props }: HTMLMotionProps<"div"> & { delay?: number; y?: number }) {
  return <motion.div initial={{ opacity: 0, y }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.3, ease: EASE, delay }} {...props} />;
}

/** Staggers its <StaggerItem> children in on mount (dashboard cards, lists). */
export function Stagger({ children, className, step = 0.05 }: { children: ReactNode; className?: string; step?: number }) {
  return (
    <motion.div
      className={className}
      initial="hidden"
      animate="show"
      variants={{ hidden: {}, show: { transition: { staggerChildren: step } } }}
    >
      {children}
    </motion.div>
  );
}

export function StaggerItem({ className, children, ...props }: HTMLMotionProps<"div">) {
  return (
    <motion.div
      className={className}
      variants={{ hidden: { opacity: 0, y: 10 }, show: { opacity: 1, y: 0, transition: { duration: 0.3, ease: EASE } } }}
      {...props}
    >
      {children}
    </motion.div>
  );
}
