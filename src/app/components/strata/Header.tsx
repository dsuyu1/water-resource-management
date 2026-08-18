import { useEffect, useRef, useState } from "react";
import { Moon, Sun, Menu, ChevronDown, Check, LogOut, User } from "lucide-react";
import { StrataLogo } from "./StrataLogo";
import { FONT_LABEL, HAIRLINE, Label } from "./Primitives";
import { useApp, type ViewKey } from "../../state/AppState";
import { can, roleDef } from "../../lib/rbac";
import { summarise } from "../../lib/alerts";
import { filterAlerts } from "../../lib/rbac";
import { membershipAt } from "../../lib/tenancy";
import { href } from "../../lib/router";

const NAV: { key: ViewKey; label: string; permission: Parameters<typeof can>[1] }[] = [
  { key: "overview",   label: "Overview",   permission: "view:overview" },
  { key: "alerts",     label: "Alerts",     permission: "view:alerts" },
  { key: "meters",     label: "Meters",     permission: "view:meters" },
  { key: "ingest",     label: "Ingest",     permission: "view:ingest" },
  { key: "compliance", label: "Compliance", permission: "view:compliance" },
  { key: "directory",  label: "Directory",  permission: "view:directory" },
  { key: "settings",   label: "Settings",   permission: "view:settings" },
];

export function Header() {
  const { role, scope, user, view, setView, theme, toggleTheme, alerts, setAlertsStatusFilter } = useApp();
  const open = summarise(filterAlerts(scope, alerts));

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
      <div className="flex items-center" style={{ gap: 14, minWidth: 0 }}>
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
        <SiteSwitcher />
      </div>

      {/* Real anchors, not buttons: middle-click, copy-link and open-in-new-tab
          all work, and a dispatcher can paste a view straight into a message. */}
      <nav
        aria-label="Primary"
        className="flex items-center gap-1 p-1"
        style={{ background: "var(--chrome-bg)", borderRadius: 4 }}
      >
        {NAV.filter((n) => can(role, n.permission)).map((n) => (
          <a
            key={n.key}
            href={href({ view: n.key })}
            aria-current={view === n.key ? "page" : undefined}
            className="strata-chip"
            data-active={view === n.key}
            style={{ fontSize: 12, position: "relative", textDecoration: "none" }}
          >
            {n.label}
            {n.key === "alerts" && open.overdue > 0 && (
              <>
                <span
                  aria-hidden="true"
                  style={{
                    marginLeft: 6, width: 5, height: 5, borderRadius: "50%",
                    background: "#D6342A", display: "inline-block",
                  }}
                />
                <span className="strata-visually-hidden">{`, ${open.overdue} overdue`}</span>
              </>
            )}
          </a>
        ))}
      </nav>

      <div className="flex items-center" style={{ gap: 12 }}>
        <HamburgerMenu
          theme={theme}
          toggleTheme={toggleTheme}
          ticketCount={open.byStatus.assigned}
          roleInfo={roleDef(role).name}
          canSeeAudit={can(role, "view:audit")}
          setView={setView}
          setAlertsStatusFilter={setAlertsStatusFilter}
          zoneNote={scope.allZones ? "All zones" : `${scope.zoneIds.length} zones`}
        />
        <AccountMenu />
      </div>
    </header>
  );
}

/**
 * Site switcher.
 *
 * Not a re-authentication — one identity, many memberships, so this is a scope
 * change on the session that is already open. It only appears when the
 * principal actually holds more than one membership, which for utility staff is
 * never and for a contractor working four cities is the whole point.
 *
 * The role shown against each site is the role *there*: the same person can be
 * an analyst at one utility and a contractor at another.
 */
function SiteSwitcher() {
  const { principal, site, availableSites, setActiveSite } = useApp();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  if (!principal || !site) return null;

  // A single membership is not a choice — show it as a label, not a control.
  if (availableSites.length < 2) {
    return (
      <span
        style={{
          fontFamily: FONT_LABEL, fontSize: 12, color: "var(--chip-color-strong)",
          paddingLeft: 14, borderLeft: HAIRLINE, whiteSpace: "nowrap",
        }}
      >
        {site.utilityName}
      </span>
    );
  }

  return (
    <div ref={ref} style={{ position: "relative", paddingLeft: 14, borderLeft: HAIRLINE }}>
      <button
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={`Site: ${site.utilityName}. Change site.`}
        className="flex items-center"
        style={{
          gap: 6, padding: "5px 8px", borderRadius: 4, background: "var(--chrome-bg)",
          fontFamily: FONT_LABEL, fontSize: 12, color: "var(--strata-ink)", whiteSpace: "nowrap",
        }}
      >
        {site.utilityName}
        <span style={{ color: "var(--chip-color)", fontSize: 11 }}>{availableSites.length}</span>
        <ChevronDown size={13} aria-hidden="true" />
      </button>

      {open && (
        <div
          role="listbox"
          aria-label="Sites you have access to"
          style={{
            position: "absolute", left: 14, top: "calc(100% + 6px)", zIndex: 90, width: 280,
            background: "var(--strata-panel)", border: HAIRLINE, borderRadius: 8,
            boxShadow: "0 12px 40px rgba(0,0,0,0.22)", padding: 6,
          }}
        >
          <div style={{ padding: "6px 10px 8px", borderBottom: HAIRLINE, marginBottom: 4 }}>
            <Label style={{ fontSize: 10, letterSpacing: "0.6px", textTransform: "uppercase" }}>
              Your access · one account
            </Label>
          </div>
          {availableSites.map((s) => {
            const m = membershipAt(principal, s.id);
            const active = s.id === site.id;
            return (
              <button
                key={s.id}
                role="option"
                aria-selected={active}
                onClick={() => { setActiveSite(s.id); setOpen(false); }}
                className="flex items-center justify-between w-full"
                style={{
                  gap: 10, padding: "9px 10px", borderRadius: 5, textAlign: "left",
                  background: active ? "var(--chrome-bg)" : "transparent",
                }}
              >
                <span className="flex flex-col" style={{ gap: 2, minWidth: 0 }}>
                  <span style={{ fontFamily: FONT_LABEL, fontSize: 12.5, color: "var(--strata-ink)" }}>
                    {s.utilityName}
                  </span>
                  <span style={{ fontSize: 11, color: "var(--chip-color)" }}>
                    {m ? roleDef(m.role).name : "No membership"}
                    {s.telemetry === "onboarding" && " · onboarding"}
                  </span>
                </span>
                {active && <Check size={14} aria-hidden="true" style={{ flexShrink: 0 }} />}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

/**
 * Account menu, on the avatar.
 *
 * Sign-out lives here rather than in the hamburger because this is where people
 * look for it — the avatar is the identity control, and the hamburger is for
 * app-level things. It also carries who you are and where you are standing,
 * which in a multi-tenant product is not a detail: "signed in as" is
 * incomplete without "at which utility, in which role".
 */
function AccountMenu() {
  const { user, principal, site, role, view, signOut } = useApp();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div ref={ref} style={{ position: "relative" }}>
      <button
        onClick={() => setOpen((v) => !v)}
        className="flex items-center justify-center"
        style={{
          width: 32, height: 32, borderRadius: "50%", background: "var(--strata-ink)",
          color: "var(--strata-bg)", cursor: "pointer", border: HAIRLINE,
          fontFamily: FONT_LABEL, fontSize: 12, fontWeight: 600,
        }}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`Account — ${user.name}`}
      >
        <span aria-hidden="true">{user.name.charAt(0)}</span>
      </button>

      {open && (
        <div
          role="menu"
          style={{
            position: "absolute", right: 0, top: "calc(100% + 6px)", zIndex: 90, width: 258,
            background: "var(--strata-panel)", border: HAIRLINE, borderRadius: 8,
            boxShadow: "0 12px 40px rgba(0,0,0,0.22)", padding: 6,
          }}
        >
          <div className="flex flex-col" style={{ gap: 3, padding: "8px 10px 10px", borderBottom: HAIRLINE, marginBottom: 4 }}>
            <span style={{ fontFamily: FONT_LABEL, fontWeight: 500, fontSize: 13, color: "var(--strata-ink)" }}>
              {user.name}
            </span>
            <span style={{ fontFamily: "'Geist Mono', monospace", fontSize: 11, color: "var(--chip-color)", wordBreak: "break-all" }}>
              {principal?.email}
            </span>
            <span style={{ fontSize: 11, color: "var(--chip-color)", marginTop: 3 }}>
              {roleDef(role).name} at {site?.utilityName}
            </span>
          </div>

          <a
            role="menuitem"
            href={href({ view: "profile" })}
            onClick={() => setOpen(false)}
            aria-current={view === "profile" ? "page" : undefined}
            className="flex items-center w-full"
            style={{
              gap: 9, padding: "9px 10px", borderRadius: 5, textDecoration: "none",
              fontFamily: FONT_LABEL, fontSize: 12, color: "var(--strata-ink)",
            }}
          >
            <User size={14} aria-hidden="true" style={{ color: "var(--chip-color)" }} />
            My profile
          </a>

          <button
            role="menuitem"
            onClick={() => { setOpen(false); signOut(); }}
            className="flex items-center w-full"
            style={{
              gap: 9, padding: "9px 10px", borderRadius: 5, textAlign: "left", cursor: "pointer",
              fontFamily: FONT_LABEL, fontSize: 12, color: "var(--strata-ink)",
            }}
          >
            <LogOut size={14} aria-hidden="true" style={{ color: "var(--chip-color)" }} />
            Sign out
          </button>
        </div>
      )}
    </div>
  );
}

function HamburgerMenu({
  theme, toggleTheme, ticketCount, roleInfo, canSeeAudit, zoneNote, setView, setAlertsStatusFilter,
}: {
  theme: string;
  toggleTheme: () => void;
  ticketCount: number;
  roleInfo: string;
  canSeeAudit: boolean;
  zoneNote: string;
  setView: (v: ViewKey) => void;
  setAlertsStatusFilter: (s: "open" | "all" | import("../../lib/alerts").AlertStatus) => void;
}) {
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
            <div
              className="flex items-center justify-between w-full"
              style={{ padding: "9px 10px", fontFamily: FONT_LABEL, fontSize: 12, color: "var(--strata-ink)" }}
            >
              <span>Role here</span>
              <span style={{ color: "var(--chip-color)", fontSize: 11 }}>{roleInfo}</span>
            </div>
            <div
              className="flex items-center justify-between w-full"
              style={{ padding: "9px 10px", fontFamily: FONT_LABEL, fontSize: 12, color: "var(--strata-ink)" }}
            >
              <span>Data scope</span>
              <span style={{ color: "var(--chip-color)", fontSize: 11 }}>{zoneNote}</span>
            </div>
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
            {canSeeAudit && (
              <button
                role="menuitem"
                onClick={() => { setView("audit"); setOpen(false); }}
                className="flex items-center justify-between w-full"
                style={{ padding: "9px 10px", borderRadius: 5, textAlign: "left", cursor: "pointer", fontFamily: FONT_LABEL, fontSize: 12, color: "var(--strata-ink)" }}
              >
                <span>Audit Trail</span>
              </button>
            )}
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


