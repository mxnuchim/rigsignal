import type { ReactNode } from "react";

export function Empty({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-2 px-6 py-14 text-center">
      <p className="text-lg font-semibold">{title}</p>
      {children && <p className="max-w-[48ch] text-mute">{children}</p>}
      {action && <div className="mt-3">{action}</div>}
    </div>
  );
}
