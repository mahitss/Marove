import { cn } from "@/lib/utils";

type BrandMarkProps = {
  className?: string;
};

export function BrandMark({ className }: BrandMarkProps) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "flex size-8 shrink-0 items-center justify-center rounded-lg bg-neutral-950 text-white",
        className,
      )}
    >
      <svg viewBox="0 0 24 24" fill="none" className="size-[18px]">
        <path
          d="M4 13.5v-3M9 17V7M15 15.5v-7M20 13.5v-3"
          stroke="currentColor"
          strokeWidth="2.25"
          strokeLinecap="round"
        />
      </svg>
    </span>
  );
}
