"use client";

import { motion } from "framer-motion";
import type { ReactNode } from "react";
import { EASE } from "@/components/app/motion";

/** Page transition: a template re-mounts on every navigation, so each page fades in once. */
export default function Template({ children }: { children: ReactNode }) {
  return (
    <motion.div className="h-full" initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.25, ease: EASE }}>
      {children}
    </motion.div>
  );
}
