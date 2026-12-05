"use client";

import clsx from "clsx";
import { createContext, useCallback, useContext, useEffect, useMemo, useReducer, useRef, useState, type Dispatch } from "react";
import { api } from "@/lib/client/api";
import { initialState, reducer, type Action, type AppState } from "@/lib/client/store";
import type { ConversationId, ServerEvent } from "@/lib/shared/types";
import { Sidebar } from "./Sidebar";
import { ChatView } from "./ChatView";
import { Inspector } from "./Inspector";
import { NewBotDrawer } from "./BotForms";
import { NewRoomDrawer } from "./RoomForms";
import { SettingsPanel } from "./SettingsPanel";
import { ConnectionsPanel } from "./ConnectionsPanel";
import { WorkView } from "./WorkView";

export type Panel = { kind: "new-bot" } | { kind: "new-room" } | { kind: "settings" } | { kind: "connections" } | null;

export type MainView = "chat" | "work";

export type WorkTab =
  | "home"
  | "canvas"
  | "approvals"
  | "agents"
  | "schedules"
  | "integrations"
  | "skills"
  | "memory"
  | "models"
  | "audit";

export type InspectorTab = "details" | "memory" | "browser" | "members" | "settings";
export interface InspectorState {
  open: boolean;
  tab: InspectorTab;
}

interface AppContext {
  state: AppState;
  dispatch: Dispatch<Action>;
  open: (id: ConversationId | null) => void;
  refresh: () => Promise<void>;
  setPanel: (panel: Panel) => void;
  inspector: InspectorState;
  setInspector: (next: InspectorState) => void;
  sidebarOpen: boolean;
  setSidebarOpen: (open: boolean) => void;
  toast: (message: string) => void;
  mainView: MainView;
  setMainView: (view: MainView) => void;
  workTab: WorkTab;
  openWork: (tab: WorkTab, runId?: string) => void;
  selectedRunId: string | null;
  setSelectedRunId: (id: string | null) => void;
  pendingApprovalCount: number;
}

const Ctx = createContext<AppContext | null>(null);

export function useApp(): AppContext {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error("useApp outside OpenCrewBotApp");
  return ctx;
}

function remember(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // storage may be unavailable
  }
}

function recall<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw === null ? fallback : (JSON.parse(raw) as T);
  } catch {
    return fallback;
  }
}

const isWide = () => window.matchMedia("(min-width: 1280px)").matches;

export function OpenCrewBotApp() {
  const [state, dispatch] = useReducer(reducer, initialState);
  const [panel, setPanel] = useState<Panel>(null);
  const [inspector, setInspectorState] = useState<InspectorState>({ open: false, tab: "details" });
  const [sidebarOpen, setSidebarState] = useState(true);
  const [toastText, setToastText] = useState<string | null>(null);
  const [mainView, setMainViewState] = useState<MainView>("work");
  const [workTab, setWorkTabState] = useState<WorkTab>("home");
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);
  const [pendingApprovalCount, setPendingApprovalCount] = useState(0);

  const setMainView = useCallback((view: MainView) => {
    setMainViewState(view);
    remember("nexora:view", view);
  }, []);

  const openWork = useCallback((tab: WorkTab, runId?: string) => {
    setWorkTabState(tab);
    setMainViewState("work");
    if (runId !== undefined) setSelectedRunId(runId);
    remember("nexora:view", "work");
    remember("nexora:workTab", tab);
    if (window.location.hash !== `#work:${tab}`) {
      window.history.replaceState(null, "", `#work:${tab}`);
    }
  }, []);

  const activeRef = useRef<ConversationId | null>(null);
  useEffect(() => {
    activeRef.current = state.active;
  }, [state.active]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- one-time restore from localStorage
    setInspectorState({ open: isWide() && recall("nexora:inspector", false), tab: "details" });
    setSidebarState(recall("nexora:sidebar", true));
    const hash = decodeURIComponent(window.location.hash.slice(1));
    if (hash.startsWith("work:")) {
      const t = hash.slice(5) as WorkTab;
      setWorkTabState(t);
      setMainViewState("work");
    } else if (hash.startsWith("dm:") || hash.startsWith("room:")) {
      setMainViewState("chat");
    } else {
      setMainViewState(recall<MainView>("nexora:view", "work"));
      setWorkTabState(recall<WorkTab>("nexora:workTab", "home"));
    }
  }, []);

  // Keep live pending approvals badge fresh via SSE version bumps.
  useEffect(() => {
    void api
      .approvals("pending")
      .then((d) => setPendingApprovalCount(d.approvals.length))
      .catch(() => {});
  }, [state.approvalsVersion, state.loaded]);

  const setInspector = useCallback((next: InspectorState) => {
    setInspectorState(next);
    if (isWide()) remember("nexora:inspector", next.open);
  }, []);

  const setSidebarOpen = useCallback((open: boolean) => {
    setSidebarState(open);
    remember("nexora:sidebar", open);
  }, []);

  const toast = useCallback((message: string) => {
    setToastText(message);
    window.setTimeout(() => setToastText((t) => (t === message ? null : t)), 4200);
  }, []);

  const refresh = useCallback(async () => {
    const data = await api.bootstrap();
    dispatch({ type: "bootstrap", ...data });
  }, []);

  const loadTranscript = useCallback(
    async (id: ConversationId) => {
      try {
        const { messages, running } = await api.messages(id);
        dispatch({ type: "transcript", id, messages, running });
      } catch (error) {
        toast(error instanceof Error ? error.message : "Couldn't load messages.");
      }
    },
    [toast],
  );

  const open = useCallback(
    (id: ConversationId | null) => {
      dispatch({ type: "open", id });
      if (id) {
        setMainViewState("chat");
        remember("nexora:view", "chat");
        void loadTranscript(id);
        if (window.location.hash !== `#${id}`) window.history.replaceState(null, "", `#${id}`);
      } else {
        window.history.replaceState(null, "", window.location.pathname);
      }
    },
    [loadTranscript],
  );

  useEffect(() => {
    (async () => {
      const params = new URLSearchParams(window.location.search);
      const connected = params.get("connected");
      if (connected) {
        const ok = params.get("status") !== "failed";
        toast(ok ? `${connected.charAt(0).toUpperCase()}${connected.slice(1)} connected. Toggle it on for an agent in its Details.` : `Connecting ${connected} didn't finish.`);
        if (ok) void api.connectionsChanged().catch(() => {});
        window.history.replaceState(null, "", window.location.pathname + window.location.hash);
        setPanel({ kind: "connections" });
      }
      try {
        const data = await api.bootstrap();
        dispatch({ type: "bootstrap", ...data });
        const fromHash = decodeURIComponent(window.location.hash.slice(1));
        const ids = new Set(data.conversations.map((c) => c.id));
        if (fromHash && ids.has(fromHash)) {
          open(fromHash);
        } else if (!fromHash.startsWith("work:") && data.bots.length) {
          // Pre-select first specialist in background so toggling Chat is instant.
          const lead = data.bots.find((b) => b.handle === "chief-of-staff") ?? data.bots[0];
          dispatch({ type: "open", id: `dm:${lead.id}` });
          void loadTranscript(`dm:${lead.id}`);
        }
      } catch (error) {
        toast(error instanceof Error ? error.message : "Couldn't reach the server.");
      }
    })();
  }, [open, loadTranscript, toast]);

  // One live SSE stream covering messages, runs, tasks, approvals, schedules, memory & integrations.
  useEffect(() => {
    let dropped = false;
    let refetch: number | undefined;
    const source = new EventSource("/api/events");
    source.onopen = () => {
      if (!dropped) return;
      dropped = false;
      void refresh();
      if (activeRef.current) void loadTranscript(activeRef.current);
    };
    source.onerror = () => {
      dropped = true;
    };
    source.onmessage = (e) => {
      const event = JSON.parse(e.data) as ServerEvent;
      dispatch({ type: "event", event });
      if (event.type === "bots-changed" || event.type === "rooms-changed") {
        window.clearTimeout(refetch);
        refetch = window.setTimeout(() => void refresh(), 150);
      }
    };
    return () => source.close();
  }, [refresh, loadTranscript]);

  const activeUnreadMarker = state.active ? state.transcripts[state.active]?.length : 0;
  useEffect(() => {
    if (mainView === "chat" && state.active && document.visibilityState === "visible") {
      void api.read(state.active).catch(() => {});
    }
  }, [mainView, state.active, activeUnreadMarker]);

  const value = useMemo(
    () => ({
      state,
      dispatch,
      open,
      refresh,
      setPanel,
      inspector,
      setInspector,
      sidebarOpen,
      setSidebarOpen,
      toast,
      mainView,
      setMainView,
      workTab,
      openWork,
      selectedRunId,
      setSelectedRunId,
      pendingApprovalCount,
    }),
    [state, open, refresh, inspector, setInspector, sidebarOpen, setSidebarOpen, toast, mainView, setMainView, workTab, openWork, selectedRunId, pendingApprovalCount],
  );
  const showInspector = mainView === "chat" && inspector.open && Boolean(state.active);

  return (
    <Ctx.Provider value={value}>
      <div className="flex h-full w-full bg-app text-ink">
        <div
          className={clsx(
            "dark-rail h-full shrink-0 border-r border-side-line bg-side",
            sidebarOpen ? "flex w-[268px]" : "hidden",
          )}
        >
          <Sidebar />
        </div>
        <main className="relative flex h-full min-w-0 flex-1 bg-app">
          {mainView === "work" ? <WorkView /> : <ChatView />}
        </main>
        {showInspector && (
          <>
            <button
              aria-label="Close details"
              className="fixed inset-0 z-30 bg-[#101522]/35 xl:hidden"
              onClick={() => setInspector({ ...inspector, open: false })}
            />
            <div className="fixed inset-y-0 right-0 z-30 w-full max-w-[390px] border-l border-line bg-app shadow-pop xl:static xl:z-auto xl:w-[372px] xl:max-w-none xl:shadow-none">
              <Inspector />
            </div>
          </>
        )}
      </div>
      {panel?.kind === "new-bot" && <NewBotDrawer onClose={() => setPanel(null)} />}
      {panel?.kind === "new-room" && <NewRoomDrawer onClose={() => setPanel(null)} />}
      {panel?.kind === "settings" && <SettingsPanel onClose={() => setPanel(null)} />}
      {panel?.kind === "connections" && <ConnectionsPanel onClose={() => setPanel(null)} />}
      {toastText && (
        <div
          role="status"
          className="fixed bottom-6 left-1/2 z-50 -translate-x-1/2 rounded-xl bg-side px-4 py-2.5 text-[13px] font-medium text-side-ink shadow-pop ring-1 ring-side-line"
        >
          {toastText}
        </div>
      )}
    </Ctx.Provider>
  );
}
