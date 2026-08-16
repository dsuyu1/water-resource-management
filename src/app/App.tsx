import { useEffect, useRef, useState } from "react";
import { Header } from "./components/strata/Header";
import { Assistant } from "./components/strata/Assistant";
import { AppStateProvider, useApp } from "./state/AppState";
import { OverviewView } from "./views/OverviewView";
import { AlertsView } from "./views/AlertsView";
import { MetersView } from "./views/MetersView";
import { IngestView } from "./views/IngestView";
import { DirectoryView } from "./views/DirectoryView";
import { SettingsView } from "./views/SettingsView";
import { ProfileView } from "./views/ProfileView";
import type { Viewport } from "./components/strata/MapPanel";

export function getViewport(): Viewport {
  if (typeof window === "undefined") return "desktop";
  const w = window.innerWidth;
  return w < 768 ? "mobile" : w < 1024 ? "tablet" : "desktop";
}

export function useViewport(): Viewport {
  const [viewport, setViewport] = useState<Viewport>(getViewport);
  useEffect(() => {
    const check = () => setViewport(getViewport());
    window.addEventListener("resize", check);
    return () => window.removeEventListener("resize", check);
  }, []);
  return viewport;
}

export default function App() {
  return (
    <AppStateProvider>
      <Shell />
    </AppStateProvider>
  );
}

function Shell() {
  const { view, theme } = useApp();
  const viewport = useViewport();
  // The header wraps to two rows on narrow screens, and the stacked layout pins
  // its hero map underneath it — so measure rather than assume a height.
  const headerRef = useRef<HTMLDivElement>(null);
  const [headerH, setHeaderH] = useState(56);

  useEffect(() => {
    const el = headerRef.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => setHeaderH(entry.contentRect.height));
    ro.observe(el);
    setHeaderH(el.getBoundingClientRect().height);
    return () => ro.disconnect();
  }, []);

  return (
    <div className="w-full h-screen flex flex-col" style={{ background: "var(--strata-bg)", color: "var(--strata-ink)" }}>
      <GlobalStyles />
      <div ref={headerRef} style={{ flexShrink: 0 }}>
        <Header />
      </div>

      <div className="flex flex-1 min-h-0">
        {view === "overview" && <OverviewView viewport={viewport} theme={theme} headerH={headerH} />}
        {view === "alerts" && <ScrollArea><AlertsView /></ScrollArea>}
        {view === "meters" && <ScrollArea><MetersView /></ScrollArea>}
        {view === "ingest" && <ScrollArea><IngestView /></ScrollArea>}
        {view === "directory" && <ScrollArea><DirectoryView /></ScrollArea>}
        {view === "settings" && <ScrollArea><SettingsView /></ScrollArea>}
        {view === "profile" && <ScrollArea><ProfileView /></ScrollArea>}
      </div>

      <Assistant />
    </div>
  );
}

function ScrollArea({ children }: { children: React.ReactNode }) {
  return (
    <div
      className="strata-scroll"
      style={{ flex: 1, minWidth: 0, overflowY: "auto", overflowX: "hidden", background: "var(--strata-panel)" }}
    >
      {children}
    </div>
  );
}

function GlobalStyles() {
  return (
    <style>{`
      .strata-chrome {
        backdrop-filter: blur(25px);
        -webkit-backdrop-filter: blur(25px);
        background: var(--chrome-bg);
        border-radius: 4px;
        font-family: 'Geist Mono', monospace;
      }
      .strata-chip {
        font-family: 'Geist', sans-serif;
        font-weight: 500;
        font-size: 10px;
        line-height: 15px;
        padding: 4px 8px;
        border-radius: 2px;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        color: var(--chip-color);
        background: transparent;
        transition: background 160ms, color 160ms;
        white-space: nowrap;
        text-transform: capitalize;
      }
      .strata-chip[data-active="true"] {
        background: var(--chip-active-bg);
        color: var(--chip-active-color);
        box-shadow: 0 1px 0.75px rgba(0, 0, 0, 0.25);
      }
      .strata-label {
        font-family: 'Geist', sans-serif;
        font-weight: 400;
        font-size: 12px;
        line-height: 15px;
        color: var(--chip-color);
      }
      .strata-tick-text {
        font-family: 'Geist', sans-serif;
        font-weight: 400;
        font-size: 12px;
        line-height: 18px;
        letter-spacing: 0.3px;
        color: var(--chip-color-strong);
      }
      /* Stable scrollbar: same width idle / hover / active, no gutter shift. */
      .strata-scroll {
        scrollbar-width: thin;
        scrollbar-color: var(--chip-color) var(--strata-panel);
      }
      .strata-scroll::-webkit-scrollbar {
        width: 8px;
        height: 8px;
        background-color: var(--strata-panel);
      }
      .strata-scroll::-webkit-scrollbar-track,
      .strata-scroll::-webkit-scrollbar-track:hover,
      .strata-scroll::-webkit-scrollbar-track:active,
      .strata-scroll::-webkit-scrollbar-track-piece,
      .strata-scroll::-webkit-scrollbar-corner {
        background-color: var(--strata-panel);
        border: 0;
        box-shadow: none;
      }
      .strata-scroll::-webkit-scrollbar-thumb {
        background-color: var(--chip-color);
        border-radius: 8px;
        border: 0;
        background-clip: padding-box;
        min-height: 24px;
      }
      .strata-scroll::-webkit-scrollbar-thumb:hover,
      .strata-scroll::-webkit-scrollbar-thumb:active {
        background-color: var(--chip-color-strong);
      }
      .strata-scroll::-webkit-scrollbar-button,
      .strata-scroll::-webkit-resizer { display: none; }
      .strata-divider {
        width: 6px;
        flex-shrink: 0;
        cursor: col-resize;
        background: transparent;
      }
      input[type="checkbox"] { accent-color: var(--strata-ink); }
      button { cursor: pointer; }
      button:disabled { cursor: default; }
      @media (pointer: coarse) {
        .strata-chip { min-height: 40px; padding: 10px 14px; }
      }
      @media (prefers-reduced-motion: reduce) {
        * { transition: none !important; }
      }
    `}</style>
  );
}
