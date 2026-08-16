import { useEffect, useRef, useState } from "react";
import { Moon, Sun, Menu, User } from "lucide-react";
import { StrataLogo } from "./StrataLogo";
import { FONT_LABEL, HAIRLINE, Label } from "./Primitives";
import { useApp, type ViewKey } from "../../state/AppState";
import { ROLES, can, roleDef, seesAllZones, visibleZones } from "../../lib/rbac";
import { TENANT } from "../../lib/format";
import { summarise } from "../../lib/alerts";
import { filterAlerts } from "../../lib/rbac";
import { Assistant } from "./Assistant";

const NAV: { key: ViewKey; label: string; permission: Parameters<typeof can>[1] }[] = [
  { key: "overview", label: "Overview", permission: "view:overview" },
  { key: "alerts",   label: "Alerts",   permission: "view:alerts" },
  { key: "meters",   label: "Meters",   permission: "view:meters" },
  { key: "ingest",   label: "Ingest",   permission: "view:ingest" },
  { key: "directory",label: "Directory",permission: "view:settings" },
  { key: "settings", label: "Settings", permission: "view:settings" },
];

export function Header() {
  const { role, setRole, user, view, setView, theme, toggleTheme, alerts, setAlertsStatusFilter } = useApp();
  const open = summarise(filterAlerts(role, alerts));

  return (
    <header
      className="flex items-center justify-between gap-4 px-6 py-3 flex-wrap"
      style={{
        background: "var(--strata-bg)",
        borderColor: "var(--hairline)",
        borderBottomWidth: 1,
        borderBottomStyle: "solid",
      }}
    >
      <button
        onClick={() => setView("overview")}
        className="flex items-center"
        style={{ gap: 4, minWidth: 0, cursor: "pointer", background: "none", border: "none", padding: 0, outline: "none" }}
      >
        <StrataLogo />
        <span
          style={{
            fontFamily: FONT_LABEL, fontWeight: 700, fontSize: 9, letterSpacing: "0.5px",
            textTransform: "uppercase", color: "var(--chip-color)", whiteSpace: "nowrap",
            transform: "translateY(4px)",
          }}
        >
          Beta
        </span>
      </button>

      <nav className="flex items-center gap-1 p-1" style={{ background: "var(--chrome-bg)", borderRadius: 4 }}>
        {NAV.filter((n) => can(role, n.permission)).map((n) => (
          <button
            key={n.key}
            onClick={() => setView(n.key)}
            className="strata-chip"
            data-active={view === n.key}
            style={{ fontSize: 12, position: "relative" }}
          >
            {n.label}
            {n.key === "alerts" && open.overdue > 0 && (
              <span
                aria-label={`${open.overdue} overdue`}
                style={{
                  marginLeft: 6, width: 5, height: 5, borderRadius: "50%",
                  background: "#D6342A", display: "inline-block",
                }}
              />
            )}
          </button>
        ))}
      </nav>

      <div className="flex items-center" style={{ gap: 12 }}>
        <HamburgerMenu theme={theme} toggleTheme={toggleTheme} ticketCount={open.byStatus.assigned} roleInfo={roleDef(role as any).name} setView={setView} setAlertsStatusFilter={setAlertsStatusFilter} />
        <button
          onClick={() => setView("profile")}
          className="flex items-center justify-center"
          style={{
            width: 32, height: 32, borderRadius: "50%", background: "var(--strata-ink)",
            color: "var(--strata-bg)", cursor: "pointer", border: HAIRLINE,
            fontFamily: FONT_LABEL, fontSize: 12, fontWeight: 600,
          }}
          aria-label="My Profile"
        >
          {user.name.charAt(0)}
        </button>
      </div>
    </header>
  );
}

function HamburgerMenu({ theme, toggleTheme, ticketCount, roleInfo, setView, setAlertsStatusFilter }: { theme: string; toggleTheme: () => void; ticketCount: number; roleInfo: string; setView: (v: import("../state/AppState").ViewKey) => void; setAlertsStatusFilter: (s: any) => void }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener("mousedown", onDown);
    return () => window.removeEventListener("mousedown", onDown);
  }, [open]);

  return (
    <div ref={ref} style={{ position: "relative" }}>
      <button
        onClick={() => setOpen((v) => !v)}
        className="flex items-center justify-center"
        style={{
          width: 32, height: 32, borderRadius: 4, background: "transparent",
          color: "var(--chip-color-strong)", cursor: "pointer",
        }}
        aria-haspopup="menu"
        aria-expanded={open}
      >
        <Menu size={20} />
      </button>

      {open && (
        <div
          role="menu"
          style={{
            position: "absolute", right: 0, top: "calc(100% + 6px)", zIndex: 80, width: 220,
            background: "var(--strata-panel)", border: HAIRLINE, borderRadius: 8,
            boxShadow: "0 12px 40px rgba(0,0,0,0.22)", padding: 6,
          }}
        >
          <div style={{ padding: "6px 10px 8px", borderBottom: HAIRLINE, marginBottom: 4 }}>
            <span style={{ fontFamily: FONT_LABEL, fontWeight: 500, fontSize: 13, color: "var(--strata-ink)" }}>
              Waterline v0.1.0
            </span>
          </div>
          
          <div className="flex flex-col" style={{ gap: 2 }}>
            <button
              role="menuitem"
              onClick={() => setOpen(false)}
              className="flex items-center justify-between w-full"
              style={{ padding: "9px 10px", borderRadius: 5, textAlign: "left", cursor: "pointer", fontFamily: FONT_LABEL, fontSize: 12, color: "var(--strata-ink)" }}
            >
              <span>Your Role</span>
              <span style={{ color: "var(--chip-color)", fontSize: 11 }}>{roleInfo}</span>
            </button>
            <button
              role="menuitem"
              onClick={() => { setAlertsStatusFilter("assigned"); setView("alerts"); setOpen(false); }}
              className="flex items-center justify-between w-full"
              style={{ padding: "9px 10px", borderRadius: 5, textAlign: "left", cursor: "pointer", fontFamily: FONT_LABEL, fontSize: 12, color: "var(--strata-ink)" }}
            >
              <span>Assigned Tickets</span>
              <span style={{ background: "var(--chrome-bg)", padding: "2px 6px", borderRadius: 10, fontSize: 10 }}>
                {ticketCount}
              </span>
            </button>
          </div>
          
          <div style={{ margin: "4px 0", borderBottom: HAIRLINE }} />
          
          <div className="flex items-center justify-between" style={{ padding: "6px 10px" }}>
            <span style={{ fontFamily: FONT_LABEL, fontSize: 12, color: "var(--strata-ink)" }}>Theme</span>
            <div
              style={{ display: "inline-flex", alignItems: "center", padding: 2, gap: 2, borderRadius: 4, background: "var(--chrome-bg)" }}
            >
              {([
                { key: "light", Icon: Sun },
                { key: "dark", Icon: Moon },
              ] as const).map(({ key, Icon }) => (
                <button
                  key={key}
                  aria-label={`${key} theme`}
                  aria-pressed={theme === key}
                  onClick={() => theme !== key && toggleTheme()}
                  style={{
                    width: 24, height: 24, borderRadius: 2,
                    display: "inline-flex", alignItems: "center", justifyContent: "center",
                    background: theme === key ? "var(--chip-active-bg)" : "transparent",
                    color: theme === key ? "var(--chip-active-color)" : "var(--chip-color)",
                    transition: "background 160ms, color 160ms",
                  }}
                >
                  <Icon size={12} />
                </button>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}


