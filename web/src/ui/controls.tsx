// Select, Segmented, Drawer and Tooltip are adapted from BoardUI's free set
// (MIT, see THIRD_PARTY.md), re-themed and cut down to what this app uses.
import { Check, ChevronDown, Search, X } from "lucide-react";
import type { ReactNode } from "react";
import {
  Button as AriaButton,
  type ButtonProps as AriaButtonProps,
  Dialog,
  Heading,
  Input,
  Label,
  ListBox,
  ListBoxItem,
  Modal,
  ModalOverlay,
  Popover,
  SearchField as AriaSearchField,
  Select as AriaSelect,
  SelectValue,
  ToggleButton,
  ToggleButtonGroup,
} from "react-aria-components";
import { cx } from "@/lib/cx";
import { buttonLook, type LOOK, PRESS } from "./look";

export function Button({ look, className, ...p }: Omit<AriaButtonProps, "className"> & { look?: keyof typeof LOOK; className?: string }) {
  return <AriaButton {...p} className={buttonLook(look, className)} />;
}

export function IconButton({ label, className, ...p }: Omit<AriaButtonProps, "className"> & { label: string; className?: string }) {
  return <AriaButton {...p} aria-label={label} className={cx("inline-flex size-11 items-center justify-center rounded-md text-mute hover:bg-sunken hover:text-ink sm:size-10", PRESS, className)} />;
}

export interface Option<T extends string> {
  value: T;
  label: string;
}

export function Select<T extends string>({ label, hideLabel, value, options, onChange, className }: { label: string; hideLabel?: boolean; value: T; options: Option<T>[]; onChange: (v: T) => void; className?: string }) {
  return (
    <AriaSelect selectedKey={value} onSelectionChange={(k) => onChange(k as T)} className={cx("flex flex-col gap-1", className)}>
      <Label className={hideLabel ? "sr-only" : "text-sm text-mute"}>{label}</Label>
      <AriaButton className={cx("group flex min-h-11 items-center justify-between gap-2 rounded-md border border-rule-strong bg-surface px-3 text-base sm:min-h-10", "hover:bg-sunken transition-colors duration-150")}>
        <SelectValue className="truncate">{({ selectedText }) => selectedText}</SelectValue>
        <ChevronDown aria-hidden className="size-4 shrink-0 text-mute transition-transform duration-150 group-aria-expanded:rotate-180" />
      </AriaButton>
      <Popover offset={4} className="min-w-(--trigger-width) rounded-md border border-rule bg-surface p-1 shadow-float transition-opacity duration-150 data-[entering]:opacity-0 data-[exiting]:opacity-0">
        <ListBox className="max-h-72 overflow-auto outline-none">
          {options.map((o) => (
            <ListBoxItem
              key={o.value}
              id={o.value}
              textValue={o.label}
              className="group flex min-h-10 cursor-pointer items-center justify-between gap-4 rounded-sm px-2.5 outline-none data-[focused]:bg-sunken data-[selected]:font-medium"
            >
              {o.label}
              <Check aria-hidden className="invisible size-4 text-accent group-data-[selected]:visible" />
            </ListBoxItem>
          ))}
        </ListBox>
      </Popover>
    </AriaSelect>
  );
}

export function Segmented<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: Option<T>[]; onChange: (v: T) => void }) {
  return (
    <ToggleButtonGroup
      aria-label={label}
      selectionMode="single"
      disallowEmptySelection
      selectedKeys={[value]}
      onSelectionChange={(k) => onChange([...k][0] as T)}
      className="inline-flex rounded-md border border-rule-strong bg-surface p-0.5"
    >
      {options.map((o) => (
        <ToggleButton
          key={o.value}
          id={o.value}
          className="min-h-10 rounded-sm px-3 text-base whitespace-nowrap text-mute transition-colors duration-150 hover:text-ink sm:min-h-[34px] data-[selected]:bg-accent data-[selected]:font-medium data-[selected]:text-on-accent"
        >
          {o.label}
        </ToggleButton>
      ))}
    </ToggleButtonGroup>
  );
}

export function SearchField({ label, value, onChange, placeholder, className, autoFocus }: { label: string; value: string; onChange: (v: string) => void; placeholder?: string; className?: string; autoFocus?: boolean }) {
  return (
    <AriaSearchField aria-label={label} value={value} onChange={onChange} autoFocus={autoFocus} className={cx("group relative flex items-center", className)}>
      <Search aria-hidden className="pointer-events-none absolute left-3 size-4 text-mute" />
      <Input
        placeholder={placeholder}
        className="min-h-11 w-full rounded-md border border-rule-strong bg-surface pr-10 pl-9 text-base placeholder:text-mute sm:min-h-10 [&::-webkit-search-cancel-button]:hidden"
      />
      <AriaButton aria-label="Clear search" className="absolute right-1 inline-flex size-8 items-center justify-center rounded-sm text-mute group-data-[empty]:hidden hover:bg-sunken">
        <X aria-hidden className="size-4" />
      </AriaButton>
    </AriaSearchField>
  );
}

/** A panel from the right. A sheet from the bottom on phones. */
export function Drawer({ open, onClose, title, children, footer }: { open: boolean; onClose: () => void; title: ReactNode; children: ReactNode; footer?: ReactNode }) {
  return (
    <ModalOverlay
      isOpen={open}
      onOpenChange={(o) => !o && onClose()}
      isDismissable
      className="fixed inset-0 z-50 flex items-end justify-end bg-[#0008] transition-opacity duration-200 data-[entering]:opacity-0 data-[exiting]:opacity-0 sm:items-stretch"
    >
      <Modal className="flex max-h-[92dvh] w-full flex-col rounded-t-lg bg-surface shadow-float transition-transform duration-250 ease-settle data-[entering]:translate-y-full data-[exiting]:translate-y-full sm:max-h-none sm:max-w-[560px] sm:rounded-none sm:data-[entering]:translate-x-full sm:data-[entering]:translate-y-0 sm:data-[exiting]:translate-x-full sm:data-[exiting]:translate-y-0">
        <Dialog className="flex min-h-0 flex-1 flex-col outline-none">
          <header className="flex items-start justify-between gap-4 border-b border-rule px-5 py-4 sm:px-6">
            <Heading slot="title" className="text-lg font-semibold">
              {title}
            </Heading>
            <IconButton label="Close" slot="close" className="-mt-1.5 -mr-2">
              <X aria-hidden className="size-5" />
            </IconButton>
          </header>
          <div className="min-h-0 flex-1 overflow-y-auto px-5 py-5 sm:px-6">{children}</div>
          {footer && <footer className="border-t border-rule px-5 py-4 sm:px-6">{footer}</footer>}
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}
