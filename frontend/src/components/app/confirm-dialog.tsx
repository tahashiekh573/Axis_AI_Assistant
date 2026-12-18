"use client";

import { useCallback, useRef, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";

type Options = { title: string; description: string; confirmLabel?: string; destructive?: boolean };

/**
 * Accessible replacement for window.confirm(). Usage:
 *   const [confirmDialog, ask] = useConfirm();
 *   if (!(await ask({ title, description }))) return;
 *   ... render {confirmDialog}
 */
export function useConfirm(): [ReactNode, (o: Options) => Promise<boolean>] {
  const [opts, setOpts] = useState<Options | null>(null);
  const resolver = useRef<((v: boolean) => void) | null>(null);

  const ask = useCallback((o: Options) => {
    setOpts(o);
    return new Promise<boolean>((resolve) => {
      resolver.current = resolve;
    });
  }, []);

  const close = (v: boolean) => {
    resolver.current?.(v);
    resolver.current = null;
    setOpts(null);
  };

  const node = (
    <Dialog open={!!opts} onOpenChange={(o) => !o && close(false)}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{opts?.title}</DialogTitle>
          <DialogDescription>{opts?.description}</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" onClick={() => close(false)}>
            Cancel
          </Button>
          <Button variant={opts?.destructive === false ? "default" : "destructive"} onClick={() => close(true)}>
            {opts?.confirmLabel ?? "Confirm"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
  return [node, ask];
}
