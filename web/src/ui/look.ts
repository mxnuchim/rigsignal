import { cx } from "@/lib/cx";

export const PRESS = "transition-[background-color,border-color,color,scale] duration-150 active:scale-[0.98] data-[pressed]:scale-[0.98]";
export const LOOK = {
  primary: "bg-accent text-on-accent hover:bg-accent-hover",
  secondary: "border border-rule-strong bg-surface text-ink hover:bg-sunken",
  quiet: "text-accent hover:bg-sunken",
};
/** Also used on links that act as buttons. */
export const buttonLook = (look: keyof typeof LOOK = "secondary", className?: string) =>
  cx(
    "inline-flex min-h-11 cursor-pointer items-center justify-center gap-2 rounded-md px-4 text-base font-medium no-underline sm:min-h-10",
    "disabled:cursor-not-allowed disabled:opacity-50 data-[disabled]:cursor-not-allowed data-[disabled]:opacity-50",
    PRESS,
    LOOK[look],
    className,
  );
