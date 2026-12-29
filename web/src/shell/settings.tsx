import { Input, Label, TextField } from "react-aria-components";
import { RECORDED } from "@/data/client";
import { setPrefs, type Theme, usePrefs } from "@/lib/prefs";
import { Drawer, Segmented } from "@/ui/controls";

export function NameField({ autoFocus }: { autoFocus?: boolean }) {
  const { name } = usePrefs();
  return (
    <TextField value={name} onChange={(v) => setPrefs({ name: v })} maxLength={60} autoFocus={autoFocus} className="flex flex-col gap-1">
      <Label className="font-medium">Your name</Label>
      <Input autoComplete="name" className="min-h-11 rounded-md border border-rule-strong bg-surface px-3 sm:min-h-10" />
    </TextField>
  );
}

const THEMES: { value: Theme; label: string }[] = [
  { value: "system", label: "Match device" },
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
];

export function Settings({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { theme } = usePrefs();
  return (
    <Drawer open={open} onClose={onClose} title="Settings">
      <div className="flex flex-col gap-8">
        <div>
          <NameField />
          <p className="mt-2 text-sm text-mute">
            Recorded next to each alarm you acknowledge. This is not a sign-in: anyone can type any name. A real installation would need an account for each operator.
          </p>
        </div>
        <div>
          <p className="mb-2 font-medium">Appearance</p>
          <Segmented label="Appearance" value={theme} options={THEMES} onChange={(v) => setPrefs({ theme: v })} />
          <p className="mt-2 text-sm text-mute">Dark suits a dim control room.</p>
        </div>
        <div>
          <p className="mb-2 font-medium">About this data</p>
          <p className="text-mute">
            {RECORDED
              ? "This is a recording of a simulated week for 50 invented pumps. No real site is shown. Alarms you acknowledge change only in this browser tab, and reset when you reload."
              : "Everything shown comes from a simulator running on this computer: 50 invented pumps at 5 invented stations. No real site is shown."}
          </p>
        </div>
      </div>
    </Drawer>
  );
}
