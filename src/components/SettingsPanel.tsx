"use client";

import { ArrowUpRight, ShieldAlert } from "lucide-react";
import { useApp } from "./OpenCrewBotApp";
import { Drawer, StatusBadge } from "./ui";

function KeyRow({ name, envVar, ok, what, href }: { name: string; envVar: string; ok: boolean; what: string; href: string }) {
  return (
    <li className="px-4 py-3">
      <div className="flex items-center justify-between gap-3">
        <span className="text-[13.5px] font-semibold text-ink">{name}</span>
        <StatusBadge tone={ok ? "warn" : "neutral"} dot>
          {ok ? "Key set (verify)" : "Not set"}
        </StatusBadge>
      </div>
      <p className="mt-1 text-[12px] leading-snug text-mute">{what}</p>
      <div className="mt-2 flex items-center justify-between gap-2">
        <code className="rounded-md bg-raised-2 px-1.5 py-0.5 font-mono text-[11px] text-ink">{envVar}</code>
        <a
          className="inline-flex items-center gap-0.5 text-[11.5px] font-medium text-accent hover:underline"
          href={href}
          target="_blank"
          rel="noopener noreferrer"
        >
          Docs <ArrowUpRight size={12} />
        </a>
      </div>
    </li>
  );
}

export function SettingsPanel({ onClose }: { onClose: () => void }) {
  const { state, openWork } = useApp();
  const status = state.status;
  return (
    <Drawer title="Environment & Security Settings" onClose={onClose}>
      <div className="mb-4 flex items-start gap-2.5 rounded-xl bg-warn-soft p-3 text-[12px] leading-relaxed text-warn ring-1 ring-[#FDE68A]">
        <ShieldAlert size={15} className="mt-0.5 shrink-0" />
        <span>
          Key presence marks a service <strong>configured (unverified)</strong> — never LIVE. Run a read-only probe in{" "}
          <button
            className="underline font-semibold cursor-pointer"
            onClick={() => {
              onClose();
              openWork("integrations");
            }}
          >
            Integrations &amp; MCP
          </button>{" "}
          or{" "}
          <button
            className="underline font-semibold cursor-pointer"
            onClick={() => {
              onClose();
              openWork("models");
            }}
          >
            Models &amp; Usage
          </button>{" "}
          to verify live connectivity.
        </span>
      </div>

      <section>
        <h3 className="text-[11px] font-semibold tracking-[0.06em] text-mute uppercase">LLM Providers</h3>
        <ul className="mt-2 divide-y divide-line rounded-xl bg-raised ring-1 ring-line">
          {(status?.providers ?? []).map((p) => (
            <li key={p.id} className="flex items-center justify-between gap-3 px-4 py-2.5">
              <div>
                <p className="text-[13px] font-semibold text-ink">{p.label}</p>
                <code className="text-[11px] font-mono text-mute">{p.envKeys.join(" / ") || "no key required"}</code>
              </div>
              <StatusBadge tone={p.configured ? "ok" : "neutral"} dot>
                {p.configured ? "Configured" : "Not set"}
              </StatusBadge>
            </li>
          ))}
        </ul>
      </section>

      <section className="mt-6">
        <h3 className="text-[11px] font-semibold tracking-[0.06em] text-mute uppercase">Optional Research &amp; OAuth Keys</h3>
        <p className="mt-1 text-[12px] text-mute">
          Stored server-side in <code className="rounded bg-raised-2 px-1 font-mono text-[11px]">.env</code>, never exposed to the browser.
        </p>
        <ul className="mt-2 divide-y divide-line rounded-xl bg-raised ring-1 ring-line">
          <KeyRow
            name="Tavily Search"
            envVar="TAVILY_API_KEY"
            ok={Boolean(status?.keys.tavily)}
            what="Optional hosted search. Keyless DuckDuckGo + Wikipedia fallback works without a key."
            href="https://app.tavily.com"
          />
          <KeyRow
            name="Browserbase"
            envVar="BROWSERBASE_API_KEY"
            ok={Boolean(status?.keys.browserbase)}
            what="Remote headless browser sessions with live view."
            href="https://www.browserbase.com"
          />
          <KeyRow
            name="Composio"
            envVar="COMPOSIO_API_KEY"
            ok={Boolean(status?.keys.composio)}
            what="Managed OAuth app connections (Gmail, Calendar, Linear, Drive, etc.)."
            href="https://platform.composio.dev"
          />
          <KeyRow
            name="Nebius Token Factory"
            envVar="NEBIUS_API_KEY"
            ok={Boolean(status?.keys.nebius)}
            what="Open-source model hosting (optional provider in the multi-provider router)."
            href="https://tokenfactory.nebius.com"
          />
        </ul>
      </section>

      <section className="mt-6">
        <h3 className="text-[11px] font-semibold tracking-[0.06em] text-mute uppercase">Local Storage &amp; Attribution</h3>
        <p className="mt-1.5 rounded-xl bg-raised px-3.5 py-2.5 font-mono text-[11.5px] break-all text-mute ring-1 ring-line">
          {status?.dataDir ?? "data/"}
        </p>
        <p className="mt-2 text-[11.5px] text-faint">
          Nexora — Autonomous Workforce OS. Built on the OpenCrewBot open-source foundation (MIT license). Localhost-only by default; do not deploy publicly without authentication.
        </p>
      </section>
    </Drawer>
  );
}
