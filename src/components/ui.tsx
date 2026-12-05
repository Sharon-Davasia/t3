"use client";

import clsx, { type ClassValue } from "clsx";
import { X } from "lucide-react";
import { twMerge } from "tailwind-merge";
import { useEffect, useId, type ButtonHTMLAttributes, type ReactNode } from "react";

// ── Nexora Brand Mark ───────────────────────────────────────────────────

/** Custom geometric Nexora brand mark: four specialist nodes linked into a central governance nexus. */
export function NexoraLogo({ size = 32, className, light = false }: { size?: number; className?: string; light?: boolean }) {
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" fill="none" aria-hidden className={className}>
      <rect width="64" height="64" rx="16" fill={light ? "#5269AC" : "#182034"} stroke={light ? "#425796" : "#2D3B5E"} strokeWidth="2" />
      <path d="M19 20L32 32M45 20L32 32M19 44L32 32M45 44L32 32" stroke="#ACBFFF" strokeWidth="2.8" strokeLinecap="round" opacity="0.92" />
      <path d="M19 20H45M19 44H45" stroke={light ? "#E6ECFF" : "#5269AC"} strokeWidth="1.6" strokeDasharray="3 3" opacity="0.65" />
      <circle cx="19" cy="20" r="5" fill="#ACBFFF" />
      <circle cx="45" cy="20" r="5" fill="#ACBFFF" />
      <circle cx="19" cy="44" r="5" fill={light ? "#DCE4FF" : "#7D95D6"} />
      <circle cx="45" cy="44" r="5" fill={light ? "#DCE4FF" : "#7D95D6"} />
      <rect x="24" y="24" width="16" height="16" rx="4" transform="rotate(45 32 32)" fill={light ? "#101522" : "#5269AC"} stroke="#FFFFFF" strokeWidth="2.2" />
      <circle cx="32" cy="32" r="2.8" fill="#FFFFFF" />
    </svg>
  );
}

// ── Semantic Status Pills ───────────────────────────────────────────────

export type BadgeTone = "neutral" | "accent" | "ok" | "warn" | "danger";

export function StatusBadge({
  children,
  tone = "neutral",
  dot = false,
  className,
}: {
  children: ReactNode;
  tone?: BadgeTone;
  dot?: boolean;
  className?: string;
}) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-semibold tracking-[0.01em] whitespace-nowrap",
        tone === "neutral" && "bg-[#EEF0F6] text-[#475569] ring-1 ring-[#DCE1EC]",
        tone === "accent" && "bg-[#EDF1FC] text-[#5269AC] ring-1 ring-[#ACBFFF]/80",
        tone === "ok" && "bg-[#ECFDF3] text-[#15803D] ring-1 ring-[#BBF7D0]",
        tone === "warn" && "bg-[#FEF7EC] text-[#B45309] ring-1 ring-[#FDE68A]",
        tone === "danger" && "bg-[#FFF1F2] text-[#BE123C] ring-1 ring-[#FECDD3]",
        className,
      )}
    >
      {dot && (
        <span
          className={clsx(
            "h-1.5 w-1.5 shrink-0 rounded-full",
            tone === "neutral" && "bg-[#64748B]",
            tone === "accent" && "bg-[#5269AC]",
            tone === "ok" && "bg-[#15803D]",
            tone === "warn" && "bg-[#D97706]",
            tone === "danger" && "bg-[#BE123C]",
          )}
        />
      )}
      {children}
    </span>
  );
}

// ── Avatars (inherits OpenCrewBot mascot silhouette with refined styling) ─

export function Mascot({ color, size = 40, className, asleep = false }: { color: string; size?: number; className?: string; asleep?: boolean }) {
  const safeColor = color === "#f4f4f4" ? "#5269AC" : color;
  const light = isLight(safeColor);
  const face = light ? "#101522" : "#FFFFFF";
  return (
    <svg width={size} height={size} viewBox="0 0 40 40" aria-hidden className={className}>
      <rect x="2" y="2" width="36" height="36" rx="11" fill={safeColor} />
      <rect x="2" y="2" width="36" height="36" rx="11" fill="url(#nxSheen)" opacity="0.18" />
      <defs>
        <linearGradient id="nxSheen" x1="0" y1="0" x2="40" y2="40" gradientUnits="userSpaceOnUse">
          <stop stopColor="#FFFFFF" />
          <stop offset="1" stopColor="#101522" stopOpacity="0.4" />
        </linearGradient>
      </defs>
      {asleep ? (
        <g stroke={face} strokeWidth="2" strokeLinecap="round" fill="none" opacity="0.9">
          <path d="M13.5 19.5c.9.9 1.8 1.2 2.7 1.2s1.8-.3 2.7-1.2" />
          <path d="M21.1 19.5c.9.9 1.8 1.2 2.7 1.2s1.8-.3 2.7-1.2" />
        </g>
      ) : (
        <g className="mascot-eyes" opacity="0.95">
          <rect x="13.8" y="14.6" width="3.5" height="6.8" rx="1.75" fill={face} />
          <rect x="22.7" y="14.6" width="3.5" height="6.8" rx="1.75" fill={face} />
        </g>
      )}
      <path d="M16.2 25.8c1.1 1.0 2.4 1.5 3.8 1.5s2.7-.5 3.8-1.5" stroke={face} strokeWidth="1.9" strokeLinecap="round" fill="none" opacity="0.9" />
    </svg>
  );
}

function isLight(hex: string): boolean {
  const m = hex.replace("#", "").match(/^([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i);
  if (!m) return false;
  const [r, g, b] = m.slice(1).map((x) => parseInt(x, 16));
  return 0.299 * r + 0.587 * g + 0.114 * b > 186;
}

function BusyDot({ onDark = false }: { onDark?: boolean }) {
  return (
    <span
      className={clsx("absolute -right-0.5 -bottom-0.5 h-2.5 w-2.5 rounded-full border-2 bg-[#22C55E]", onDark ? "border-side" : "border-raised")}
      title="Working"
    />
  );
}

export function BotAvatar({
  bot,
  size = 40,
  busy = false,
  onDark = false,
}: {
  bot: { color: string; name: string };
  size?: number;
  busy?: boolean;
  onDark?: boolean;
}) {
  return (
    <span className="relative inline-flex shrink-0" style={{ width: size, height: size }}>
      <Mascot color={bot.color} size={size} />
      {busy && <BusyDot onDark={onDark} />}
    </span>
  );
}

export function RoomAvatar({ colors, size = 40, busy = false, onDark = false }: { colors: string[]; size?: number; busy?: boolean; onDark?: boolean }) {
  const [a = "#5269AC", b = "#7D95D6"] = colors;
  const small = Math.round(size * 0.68);
  return (
    <span className="relative inline-flex shrink-0" style={{ width: size, height: size }}>
      <Mascot color={b} size={small} className="absolute top-0 left-0 opacity-90" />
      <Mascot color={a} size={small} className="absolute right-0 bottom-0 ring-1 ring-white/40 rounded-[8px]" />
      {busy && <BusyDot onDark={onDark} />}
    </span>
  );
}

// ── Controls ────────────────────────────────────────────────────────────

export const cn = (...classes: ClassValue[]) => twMerge(clsx(classes));

type Variant = "primary" | "secondary" | "ghost" | "danger";

export function Button({
  variant = "secondary",
  size = "md",
  className,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; size?: "sm" | "md" }) {
  return (
    <button
      {...props}
      className={cn(
        "inline-flex items-center justify-center gap-1.5 rounded-xl font-medium transition-colors cursor-pointer",
        "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:cursor-not-allowed disabled:opacity-45",
        size === "sm" ? "h-8 px-3 text-[12.5px]" : "h-9 px-4 text-[13.5px]",
        variant === "primary" && "bg-accent text-accent-ink shadow-xs hover:bg-accent-hover",
        variant === "secondary" && "bg-raised text-ink ring-1 ring-line hover:bg-hover hover:ring-line-strong",
        variant === "ghost" && "text-mute hover:bg-hover hover:text-ink",
        variant === "danger" && "bg-danger-soft text-danger ring-1 ring-[#FECDD3] hover:bg-[#FFE4E6]",
        className,
      )}
    />
  );
}

export function IconButton({ label, className, children, ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { label: string }) {
  return (
    <button
      {...props}
      aria-label={label}
      title={label}
      className={cn(
        "inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl text-mute transition-colors cursor-pointer hover:bg-raised-2 hover:text-ink",
        "focus-visible:outline-2 focus-visible:outline-accent disabled:opacity-40",
        className,
      )}
    >
      {children}
    </button>
  );
}

export function Toggle({
  checked,
  onChange,
  label,
  hint,
  disabled,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  label: string;
  hint?: ReactNode;
  disabled?: boolean;
}) {
  const id = useId();
  return (
    <div className={clsx("flex items-start justify-between gap-4 py-2.5", disabled && "opacity-50")}>
      <label htmlFor={id} className="min-w-0 cursor-pointer">
        <span className="block text-[13.5px] font-medium text-ink">{label}</span>
        {hint && <span className="mt-0.5 block text-[12px] leading-snug text-mute">{hint}</span>}
      </label>
      <button
        id={id}
        type="button"
        role="switch"
        aria-checked={checked}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className={clsx(
          "relative mt-0.5 h-[22px] w-[38px] shrink-0 rounded-full transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent",
          checked ? "bg-accent" : "bg-[#CBD2DF]",
        )}
      >
        <span className={clsx("absolute top-[3px] left-[3px] h-4 w-4 rounded-full bg-white shadow-xs transition-transform", checked && "translate-x-4")} />
      </button>
    </div>
  );
}

export function Field({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1.5 block text-[12px] font-semibold tracking-[0.01em] text-mute">{label}</span>
      {children}
      {hint && <span className="mt-1.5 block text-[11.5px] leading-snug text-faint">{hint}</span>}
    </label>
  );
}

export const inputClass =
  "w-full rounded-xl bg-raised px-3.5 py-2 text-[13.5px] text-ink ring-1 ring-line placeholder:text-faint transition focus:ring-2 focus:ring-accent focus:outline-none";

export function Tabs<T extends string>({ value, tabs, onChange }: { value: T; tabs: { value: T; label: string }[]; onChange: (v: T) => void }) {
  return (
    <div role="tablist" className="inline-flex items-center gap-1 rounded-xl bg-raised-2 p-1">
      {tabs.map((t) => (
        <button
          key={t.value}
          role="tab"
          aria-selected={value === t.value}
          onClick={() => onChange(t.value)}
          className={clsx(
            "rounded-lg px-3 py-1 text-[13px] transition-colors cursor-pointer",
            value === t.value ? "bg-raised font-semibold text-ink shadow-xs" : "text-mute hover:text-ink",
          )}
        >
          {t.label}
        </button>
      ))}
    </div>
  );
}

export function Segmented<T extends string>({
  value,
  options,
  onChange,
}: {
  value: T;
  options: { value: T; label: string; hint?: string }[];
  onChange: (v: T) => void;
}) {
  return (
    <div role="radiogroup" className="grid gap-2" style={{ gridTemplateColumns: `repeat(${options.length}, minmax(0, 1fr))` }}>
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={value === o.value}
          onClick={() => onChange(o.value)}
          className={clsx(
            "rounded-xl px-3 py-2.5 text-left ring-1 transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-accent",
            value === o.value ? "bg-accent-soft ring-accent text-ink" : "bg-raised ring-line hover:bg-hover text-ink",
          )}
        >
          <span className="block text-[13px] font-semibold">{o.label}</span>
          {o.hint && <span className="mt-0.5 block text-[11.5px] leading-snug text-mute">{o.hint}</span>}
        </button>
      ))}
    </div>
  );
}

/** Modal drawer from the right on crisp light Nexora surface. */
export function Drawer({ title, onClose, children, footer }: { title: ReactNode; onClose: () => void; children: ReactNode; footer?: ReactNode }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-40 flex justify-end">
      <button aria-label="Close" className="absolute inset-0 bg-[#101522]/40 backdrop-blur-[2px]" onClick={onClose} />
      <aside role="dialog" aria-modal="true" className="relative flex h-full w-full max-w-[460px] flex-col border-l border-line bg-app text-ink shadow-pop">
        <header className="flex h-15 shrink-0 items-center justify-between gap-2 border-b border-line bg-raised px-5">
          <h2 className="truncate text-[15.5px] font-semibold text-ink">{title}</h2>
          <IconButton label="Close" onClick={onClose} className="bg-raised-2">
            <X size={16} />
          </IconButton>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-5">{children}</div>
        {footer && <footer className="flex shrink-0 items-center justify-end gap-2 border-t border-line bg-raised px-5 py-3.5">{footer}</footer>}
      </aside>
    </div>
  );
}
