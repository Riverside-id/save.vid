import { ArrowDownToLine } from "lucide-react";
import { cn } from "./cn";

/** `compact` drops the name on the narrowest phones, where the navbar has no room for it. */
export function Logo({ className, compact = false }: { className?: string; compact?: boolean }) {
  return (
    <span className={cn("inline-flex items-center gap-2.5", className)}>
      <span
        aria-hidden
        className="grid size-9 place-items-center rounded-xl bg-brand text-canvas shadow-[0_0_0_1px_rgb(255_255_255/0.08),0_8px_24px_-8px_rgb(236_72_153/0.6)]"
      >
        <ArrowDownToLine className="size-5" strokeWidth={2.5} />
      </span>
      <span className={cn("text-[17px] font-extrabold tracking-tight", compact && "max-[359px]:hidden")}>
        Social <span className="text-brand-soft">Saver</span>
      </span>
    </span>
  );
}
