import { useEffect, useRef, useState } from "react";
import { Header } from "./components/strata/Header";
import { Assistant } from "./components/strata/Assistant";
import { AppStateProvider, useApp } from "./state/AppState";
import { OverviewView } from "./views/OverviewView";
import { AlertsView } from "./views/AlertsView";
import { MetersView } from "./views/MetersView";
import { IngestView } from "./views/IngestView";
import { ComplianceView } from "./views/ComplianceView";
import { AuditView } from "./views/AuditView";
import { DirectoryView } from "./views/DirectoryView";
import { SettingsView } from "./views/SettingsView";
import { ProfileView } from "./views/ProfileView";
import { SignInView } from "./views/SignInView";
import type { Viewport } from "./components/strata/mapTypes";

function getViewport(): Viewport {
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
  const { view, theme, principal, site } = useApp();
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

  // No session, no app. Everything below this point assumes a principal and an
  // active site, which is the only honest way to hold a multi-tenant surface —
  // there is no "default tenant" to fall back to.
  if (!principal || !site) {
    return (
      <div style={{ background: "var(--strata-bg)", color: "var(--strata-ink)", minHeight: "100vh" }}>
        <GlobalStyles />
        <SignInView />
      </div>
    );
  }

  return (
    <div className="w-full h-screen flex flex-col" style={{ background: "var(--strata-bg)", color: "var(--strata-ink)" }}>
      <GlobalStyles />
      <a href="#main" className="strata-skip-link">Skip to main content</a>
      <div ref={headerRef} style={{ flexShrink: 0 }}>
        <Header />
      </div>

      <main id="main" className="flex flex-1 min-h-0">
        {view === "overview" && <OverviewView viewport={viewport} theme={theme} headerH={headerH} />}
        {view === "alerts" && <ScrollArea><AlertsView /></ScrollArea>}
        {view === "meters" && <ScrollArea><MetersView /></ScrollArea>}
        {view === "ingest" && <ScrollArea><IngestView /></ScrollArea>}
        {view === "compliance" && <ScrollArea><ComplianceView /></ScrollArea>}
        {view === "audit" && <ScrollArea><AuditView /></ScrollArea>}
        {view === "directory" && <ScrollArea><DirectoryView /></ScrollArea>}
        {view === "settings" && <ScrollArea><SettingsView /></ScrollArea>}
        {view === "profile" && <ScrollArea><ProfileView /></ScrollArea>}
      </main>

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

      /* Keyboard focus has to be visible everywhere. The app is operated under
         time pressure by people who did not choose the input device. */
      :focus-visible {
        outline: 2px solid var(--strata-ink);
        outline-offset: 2px;
        border-radius: 2px;
      }
      .strata-row:focus-visible {
        outline: 2px solid var(--strata-ink);
        outline-offset: -2px;
      }

      /* Available to screen readers, invisible on screen — table captions and
         the skip link. */
      .strata-visually-hidden {
        position: absolute;
        width: 1px; height: 1px;
        margin: -1px; padding: 0;
        overflow: hidden;
        clip: rect(0 0 0 0);
        clip-path: inset(50%);
        white-space: nowrap;
        border: 0;
      }
      .strata-skip-link {
        position: absolute;
        left: 8px; top: -60px;
        z-index: 200;
        padding: 10px 16px;
        border-radius: 4px;
        background: var(--strata-ink);
        color: var(--strata-bg);
        font-family: 'Geist', sans-serif;
        font-size: 13px;
        transition: top 120ms;
      }
      .strata-skip-link:focus {
        top: 8px;
      }

      @media (pointer: coarse) {
        .strata-chip { min-height: 40px; padding: 10px 14px; }
      }
      @media (prefers-reduced-motion: reduce) {
        * { transition: none !important; }
      }
    `}</style>
  );
}
