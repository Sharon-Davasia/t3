"use client";

import clsx from "clsx";
import {
  Activity,
  BarChart3,
  BookOpen,
  Bot as BotIcon,
  CalendarClock,
  FileSearch,
  GitBranch,
  Home,
  MoreHorizontal,
  PanelLeft,
  Pin,
  Plug,
  Plus,
  Search,
  Settings,
  ShieldCheck,
  Users,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { api } from "@/lib/client/api";
import type { Bot, ConversationSummary, Room } from "@/lib/shared/types";
import { useApp, type WorkTab } from "./OpenCrewBotApp";
import { BotAvatar, Mascot, NexoraLogo, RoomAvatar } from "./ui";

function useClickOutside(ref: React.RefObject<HTMLElement | null>, onOutside: () => void) {
  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onOutside();
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [ref, onOutside]);
}

export function Menu({
  items,
  onClose,
  className,
}: {
  items: { label: string; onClick: () => void; danger?: boolean; icon?: React.ReactNode }[];
  onClose: () => void;
  className?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useClickOutside(ref, onClose);
  return (
    <div
      ref={ref}
      role="menu"
      className={clsx("absolute z-50 min-w-48 rounded-xl bg-raised p-1.5 text-ink shadow-pop ring-1 ring-line", className)}
    >
      {items.map((item) => (
        <button
          key={item.label}
          role="menuitem"
          onClick={(e) => {
            e.stopPropagation();
            onClose();
            item.onClick();
          }}
          className={clsx(
            "flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-[13px] font-medium transition-colors cursor-pointer hover:bg-hover",
            item.danger ? "text-danger" : "text-ink",
          )}
        >
          {item.icon}
          {item.label}
        </button>
      ))}
    </div>
  );
}

const NAV_ITEMS: Array<{ tab: WorkTab; label: string; icon: React.ComponentType<{ size?: number; className?: string }>; badge?: "approvals" }> = [
  { tab: "home", label: "Command Home", icon: Home },
  { tab: "canvas", label: "Execution Canvas", icon: GitBranch },
  { tab: "approvals", label: "Approval Centre", icon: ShieldCheck, badge: "approvals" },
  { tab: "agents", label: "Specialist Agents", icon: BotIcon },
  { tab: "schedules", label: "Schedules", icon: CalendarClock },
  { tab: "integrations", label: "Integrations & MCP", icon: Plug },
  { tab: "skills", label: "Skills & Data Lab", icon: BarChart3 },
  { tab: "memory", label: "Memory Workspace", icon: BookOpen },
  { tab: "models", label: "Models & Usage", icon: Activity },
  { tab: "audit", label: "Audit Log", icon: FileSearch },
];

function ConversationRow({
  kind,
  id,
  name,
  subtitle,
  pinned,
  summary,
  bot,
  memberColors,
}: {
  kind: "room" | "bot";
  id: string;
  name: string;
  subtitle: string;
  pinned: boolean;
  summary?: ConversationSummary;
  bot?: Bot;
  memberColors?: string[];
}) {
  const { state, mainView, open, setInspector, toast } = useApp();
  const [menu, setMenu] = useState(false);
  const conversationId = `${kind === "room" ? "room" : "dm"}:${id}`;
  const active = mainView === "chat" && state.active === conversationId;
  const running = summary?.running ?? [];

  const togglePin = async () => {
    try {
      if (kind === "room") await api.updateRoom(id, { pinned: !pinned });
      else await api.updateBot(id, { pinned: !pinned });
    } catch (error) {
      toast(error instanceof Error ? error.message : "Couldn't update.");
    }
  };

  const remove = async () => {
    if (!window.confirm(`Delete ${name}? ${kind === "bot" ? "Its chat and MEMORY.md are deleted too." : "The room's chat is deleted too."}`)) return;
    try {
      if (kind === "room") await api.deleteRoom(id);
      else await api.deleteBot(id);
      if (active) open(null);
    } catch (error) {
      toast(error instanceof Error ? error.message : "Couldn't delete.");
    }
  };

  const openWith = (tab: "details" | "memory" | "settings") => {
    open(conversationId);
    setInspector({ open: true, tab });
  };

  const items =
    kind === "room"
      ? [
          { label: pinned ? "Unpin" : "Pin to top", onClick: togglePin },
          { label: "Room settings", onClick: () => openWith("settings") },
          { label: "Delete room", onClick: remove, danger: true },
        ]
      : [
          { label: pinned ? "Unpin" : "Pin to top", onClick: togglePin },
          { label: "Edit profile", onClick: () => openWith("details") },
          { label: "Memory", onClick: () => openWith("memory") },
          { label: "Delete agent", onClick: remove, danger: true },
        ];

  return (
    <li className="group relative">
      <button
        onClick={() => open(conversationId)}
        onContextMenu={(e) => {
          e.preventDefault();
          setMenu(true);
        }}
        aria-current={active ? "page" : undefined}
        className={clsx(
          "flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-left transition-colors cursor-pointer",
          active ? "bg-side-active text-side-ink ring-1 ring-[#ACBFFF]/25" : "text-side-mute hover:bg-side-hover hover:text-side-ink",
        )}
      >
        {kind === "room" ? (
          <RoomAvatar colors={memberColors ?? []} size={24} busy={running.length > 0} onDark />
        ) : (
          bot && <BotAvatar bot={bot} size={24} busy={running.length > 0} onDark />
        )}
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-1 truncate text-[12.5px] font-medium">
            <span className="truncate">{name}</span>
            {pinned && <Pin size={10} className="shrink-0 rotate-45 text-side-faint" aria-label="Pinned" />}
          </span>
          {running.length > 0 ? (
            <span className="block truncate text-[11px] text-[#4ADE80]">Working…</span>
          ) : (
            <span className="block truncate text-[10.5px] text-side-faint">{subtitle}</span>
          )}
        </span>
        {!!summary?.unread && !active && (
          <span className="tnum inline-flex h-4 min-w-4 shrink-0 items-center justify-center rounded-full bg-accent px-1 text-[10px] font-semibold text-white">
            {summary.unread}
          </span>
        )}
      </button>
      <button
        aria-label={`More for ${name}`}
        onClick={() => setMenu((m) => !m)}
        className="absolute top-1.5 right-1.5 inline-flex h-6 w-6 items-center justify-center rounded-md bg-side-surface text-side-mute opacity-0 transition-opacity group-hover:opacity-100 hover:text-side-ink focus-visible:opacity-100"
      >
        <MoreHorizontal size={13} />
      </button>
      {menu && <Menu items={items} onClose={() => setMenu(false)} className="top-8 right-1" />}
    </li>
  );
}

export function Sidebar() {
  const { state, setPanel, setSidebarOpen, mainView, workTab, openWork, pendingApprovalCount } = useApp();
  const [query, setQuery] = useState("");
  const [searching, setSearching] = useState(false);
  const [newMenu, setNewMenu] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (searching) searchRef.current?.focus();
  }, [searching]);

  const q = query.trim().toLowerCase();

  const rooms = useMemo(
    () =>
      state.rooms
        .filter((r) => !q || `${r.name} ${r.topic}`.toLowerCase().includes(q))
        .sort((a, b) => Number(b.pinned) - Number(a.pinned) || a.name.localeCompare(b.name)),
    [state.rooms, q],
  );

  const bots = useMemo(
    () =>
      state.bots
        .filter((b) => !q || `${b.name} ${b.title} ${b.handle}`.toLowerCase().includes(q))
        .sort((a, b) => Number(b.handle === "chief-of-staff") - Number(a.handle === "chief-of-staff") || a.name.localeCompare(b.name)),
    [state.bots, q],
  );

  const isMock = state.status?.mock;

  return (
    <nav aria-label="Nexora navigation" className="flex h-full w-full flex-col bg-side text-side-ink select-none">
      {/* Brand header */}
      <header className="flex h-15 shrink-0 items-center justify-between gap-2 border-b border-side-line px-3.5">
        <button
          onClick={() => openWork("home")}
          className="flex min-w-0 items-center gap-2.5 text-left cursor-pointer focus-visible:outline-2 focus-visible:outline-accent-tint rounded-lg"
        >
          <NexoraLogo size={30} className="shrink-0" />
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <span className="text-[14.5px] font-semibold tracking-[-0.02em] text-white">Nexora</span>
              {state.status && (
                <span
                  className={clsx(
                    "rounded px-1.5 py-[1px] text-[9.5px] font-semibold tracking-wider uppercase",
                    isMock ? "bg-amber-400/15 text-amber-300 ring-1 ring-amber-400/30" : "bg-emerald-400/15 text-emerald-300 ring-1 ring-emerald-400/30",
                  )}
                  title={isMock ? "Running in explicit scripted mock mode (no LLM key configured)" : "Live LLM provider configured"}
                >
                  {isMock ? "MOCK" : "LIVE"}
                </span>
              )}
            </div>
            <span className="block truncate text-[10px] font-medium tracking-[0.06em] text-side-faint uppercase">Workforce OS</span>
          </div>
        </button>

        <div className="flex items-center gap-0.5">
          <button
            aria-label="Search workspace"
            onClick={() => {
              setSearching((s) => !s);
              setQuery("");
            }}
            className={clsx(
              "inline-flex h-7 w-7 items-center justify-center rounded-lg text-side-mute transition-colors cursor-pointer hover:bg-side-hover hover:text-white",
              searching && "bg-side-active text-white",
            )}
          >
            <Search size={14} />
          </button>
          <div className="relative">
            <button
              aria-label="Create agent or room"
              onClick={() => setNewMenu((v) => !v)}
              className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-side-mute transition-colors cursor-pointer hover:bg-side-hover hover:text-white"
            >
              <Plus size={15} />
            </button>
            {newMenu && (
              <Menu
                className="top-9 right-0"
                onClose={() => setNewMenu(false)}
                items={[
                  { label: "New specialist (NL / YAML)", onClick: () => openWork("agents"), icon: <BotIcon size={14} className="text-accent" /> },
                  { label: "New agent (manual)", onClick: () => setPanel({ kind: "new-bot" }), icon: <Mascot color="#5269AC" size={16} /> },
                  { label: "New collaboration room", onClick: () => setPanel({ kind: "new-room" }), icon: <Users size={14} className="text-accent" /> },
                ]}
              />
            )}
          </div>
          <button
            aria-label="Collapse sidebar"
            onClick={() => setSidebarOpen(false)}
            className="hidden h-7 w-7 items-center justify-center rounded-lg text-side-mute transition-colors cursor-pointer hover:bg-side-hover hover:text-white md:inline-flex"
          >
            <PanelLeft size={14} />
          </button>
        </div>
      </header>

      {searching && (
        <div className="border-b border-side-line px-3 py-2">
          <label className="flex h-8 items-center gap-2 rounded-lg bg-side-surface px-2.5 ring-1 ring-side-line focus-within:ring-accent-tint">
            <Search size={13} className="text-side-faint" aria-hidden />
            <input
              ref={searchRef}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => e.key === "Escape" && setSearching(false)}
              placeholder="Filter rooms & agents…"
              aria-label="Filter rooms and agents"
              className="min-w-0 flex-1 bg-transparent text-[12.5px] text-white placeholder:text-side-faint focus:outline-none"
            />
            {query && (
              <button aria-label="Clear filter" onClick={() => setQuery("")} className="text-side-faint hover:text-white">
                <X size={12} />
              </button>
            )}
          </label>
        </div>
      )}

      {/* Scrollable rail */}
      <div className="min-h-0 flex-1 overflow-y-auto px-2.5 py-3 space-y-5">
        {/* Core OS interfaces */}
        <section aria-label="Workforce modules">
          <p className="mb-1.5 px-2 text-[10px] font-semibold tracking-[0.08em] text-side-faint uppercase">Workforce OS</p>
          <ul className="space-y-0.5">
            {NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              const active = mainView === "work" && workTab === item.tab;
              return (
                <li key={item.tab}>
                  <button
                    onClick={() => openWork(item.tab)}
                    aria-current={active ? "page" : undefined}
                    className={clsx(
                      "flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-[12.5px] font-medium transition-colors cursor-pointer",
                      active
                        ? "bg-accent text-white shadow-xs"
                        : "text-side-mute hover:bg-side-hover hover:text-white",
                    )}
                  >
                    <Icon size={14.5} className={clsx("shrink-0", active ? "text-white" : "text-side-faint")} />
                    <span className="min-w-0 flex-1 truncate text-left">{item.label}</span>
                    {item.badge === "approvals" && pendingApprovalCount > 0 && (
                      <span
                        className={clsx(
                          "tnum inline-flex h-4.5 min-w-4.5 items-center justify-center rounded-full px-1.5 text-[10px] font-bold",
                          active ? "bg-white text-accent" : "bg-amber-400 text-[#101522]",
                        )}
                      >
                        {pendingApprovalCount}
                      </span>
                    )}
                  </button>
                </li>
              );
            })}
          </ul>
        </section>

        {/* Collaboration rooms */}
        <section aria-label="Collaboration rooms">
          <div className="mb-1.5 flex items-center justify-between px-2">
            <span className="text-[10px] font-semibold tracking-[0.08em] text-side-faint uppercase">Rooms ({rooms.length})</span>
            <button
              aria-label="New room"
              onClick={() => setPanel({ kind: "new-room" })}
              className="text-side-faint hover:text-white cursor-pointer"
            >
              <Plus size={12} />
            </button>
          </div>
          <ul className="space-y-0.5">
            {rooms.map((room: Room) => (
              <ConversationRow
                key={room.id}
                kind="room"
                id={room.id}
                name={room.name}
                subtitle={`${room.memberIds.length} specialists · ${room.mode}`}
                pinned={room.pinned}
                summary={state.summaries[`room:${room.id}`]}
                memberColors={room.memberIds
                  .map((mid) => state.bots.find((b) => b.id === mid)?.color)
                  .filter((c): c is string => Boolean(c))}
              />
            ))}
            {state.loaded && rooms.length === 0 && (
              <li className="px-2 py-2 text-[11.5px] text-side-faint">{q ? "No matching rooms." : "No rooms yet."}</li>
            )}
          </ul>
        </section>

        {/* Direct chats with specialists */}
        <section aria-label="Specialist direct chats">
          <div className="mb-1.5 flex items-center justify-between px-2">
            <span className="text-[10px] font-semibold tracking-[0.08em] text-side-faint uppercase">Specialists ({bots.length})</span>
            <button
              aria-label="New specialist"
              onClick={() => setPanel({ kind: "new-bot" })}
              className="text-side-faint hover:text-white cursor-pointer"
            >
              <Plus size={12} />
            </button>
          </div>
          <ul className="space-y-0.5">
            {!state.loaded && <li className="px-2 py-2 text-[11.5px] text-side-faint">Loading roster…</li>}
            {bots.map((bot) => (
              <ConversationRow
                key={bot.id}
                kind="bot"
                id={bot.id}
                name={bot.name}
                subtitle={bot.title || `@${bot.handle}`}
                pinned={bot.pinned}
                summary={state.summaries[`dm:${bot.id}`]}
                bot={bot}
              />
            ))}
            {state.loaded && bots.length === 0 && (
              <li className="px-2 py-2 text-[11.5px] text-side-faint">{q ? "No matching agents." : "No agents yet."}</li>
            )}
          </ul>
        </section>
      </div>

      {/* Footer attribution & settings */}
      <footer className="flex items-center justify-between gap-2 border-t border-side-line px-3 py-2.5">
        <div className="min-w-0">
          <p className="truncate text-[10.5px] font-medium text-side-mute">OpenCrewBot foundation</p>
          <p className="truncate text-[9.5px] text-side-faint">Local-first · MIT license</p>
        </div>
        <div className="flex items-center gap-1">
          <button
            aria-label="Connections & MCP"
            title="Connections & MCP"
            onClick={() => openWork("integrations")}
            className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-side-mute hover:bg-side-hover hover:text-white cursor-pointer"
          >
            <Plug size={14} />
          </button>
          <button
            aria-label="Environment settings"
            title="Environment settings"
            onClick={() => setPanel({ kind: "settings" })}
            className="relative inline-flex h-7 w-7 items-center justify-center rounded-lg text-side-mute hover:bg-side-hover hover:text-white cursor-pointer"
          >
            <Settings size={14} />
            {isMock && <span className="absolute top-1 right-1 h-1.5 w-1.5 rounded-full bg-amber-400" />}
          </button>
        </div>
      </footer>
    </nav>
  );
}
