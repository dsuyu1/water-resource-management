// Sign-in, email first.
//
// You cannot know which identity provider to send somebody to until you know
// who they work for, and the only thing they can tell you before authenticating
// is their email address. So: take the email, resolve the domain to an
// organization, and let that organization's configuration decide what happens
// next — their IdP, a password, or both.
//
// The discovery half is real. The leg that would leave the browser is not: no
// identity provider is contacted, no token is issued, no credential is checked.
// Every step on this screen says so, because a fake login screen that does not
// admit to being fake is the single most misleading thing a demo can contain.

import { useMemo, useState } from "react";
import { ArrowLeft, ShieldCheck } from "lucide-react";
import {
  FONT_DISPLAY, FONT_LABEL, FONT_MONO, HAIRLINE, Label, Notice, SolidButton, TextButton,
} from "../components/strata/Primitives";
import { StrataLogo } from "../components/strata/StrataLogo";
import { discover, ssoButtonLabel, type DiscoveryResult } from "../lib/auth";
import { PRINCIPALS, SSO_PROVIDER_LABEL, organizationById, sitesFor } from "../lib/tenancy";
import { useApp } from "../state/AppState";

type Step = "email" | "method";

export function SignInView() {
  const { signInAs } = useApp();
  const [step, setStep] = useState<Step>("email");
  const [email, setEmail] = useState("");
  const [result, setResult] = useState<DiscoveryResult | null>(null);
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);

  const submitEmail = (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const next = discover(email);
    setResult(next);
    setStep("method");
  };

  const back = () => {
    setStep("email");
    setResult(null);
    setPassword("");
    setError(null);
  };

  const attempt = (via: "sso" | "password" | "demo") => {
    if (!result?.principal) return;
    const failure = signInAs(result.principal, via);
    setError(failure);
  };

  return (
    <div
      className="flex flex-col items-center"
      style={{ minHeight: "100vh", background: "var(--strata-bg)", padding: "clamp(32px, 8vh, 96px) 24px 64px" }}
    >
      <div className="flex flex-col" style={{ width: "min(440px, 100%)", gap: 32 }}>
        <div className="flex items-center" style={{ gap: 6 }}>
          <StrataLogo />
          <span
            style={{
              fontFamily: FONT_LABEL, fontWeight: 700, fontSize: 9, letterSpacing: "0.5px",
              textTransform: "uppercase", color: "var(--chip-color)", transform: "translateY(4px)",
            }}
          >
            Beta
          </span>
        </div>

        {step === "email" ? (
          <EmailStep email={email} setEmail={setEmail} onSubmit={submitEmail} />
        ) : (
          <MethodStep
            result={result!}
            password={password}
            setPassword={setPassword}
            error={error}
            onBack={back}
            onAttempt={attempt}
          />
        )}

        <DemoAccounts onPick={(principalEmail) => {
          setEmail(principalEmail);
          setResult(discover(principalEmail));
          setError(null);
          setStep("method");
        }} />
      </div>
    </div>
  );
}

// ─── Step one ────────────────────────────────────────────────────────────────

function EmailStep({
  email, setEmail, onSubmit,
}: {
  email: string; setEmail: (v: string) => void; onSubmit: (e: React.FormEvent) => void;
}) {
  return (
    <form onSubmit={onSubmit} className="flex flex-col" style={{ gap: 20 }}>
      <div className="flex flex-col" style={{ gap: 8 }}>
        <h1 style={{ fontFamily: FONT_DISPLAY, fontWeight: 200, fontSize: 28, lineHeight: "34px", margin: 0, color: "var(--strata-ink)" }}>
          Sign in
        </h1>
        <Label style={{ fontSize: 13, lineHeight: "19px" }}>
          Enter your work email. We use the domain to send you to your organization's
          identity provider.
        </Label>
      </div>

      <div className="flex flex-col" style={{ gap: 7 }}>
        <label
          htmlFor="signin-email"
          style={{ fontFamily: FONT_LABEL, fontSize: 11, letterSpacing: "0.6px", textTransform: "uppercase", color: "var(--chip-color)" }}
        >
          Work email
        </label>
        <input
          id="signin-email"
          type="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          autoComplete="username"
          autoFocus
          placeholder="you@austinwater.gov"
          style={{
            padding: "11px 14px", borderRadius: 4, border: HAIRLINE,
            background: "var(--strata-panel)", color: "var(--strata-ink)",
            fontFamily: FONT_LABEL, fontSize: 14, width: "100%",
          }}
        />
      </div>

      <SolidButton onClick={() => {}} disabled={!email.trim()}>Continue</SolidButton>
      {/* The button above is inside a form, so Enter submits too. */}
      <button type="submit" className="strata-visually-hidden">Continue</button>
    </form>
  );
}

// ─── Step two ────────────────────────────────────────────────────────────────

function MethodStep({
  result, password, setPassword, error, onBack, onAttempt,
}: {
  result: DiscoveryResult;
  password: string;
  setPassword: (v: string) => void;
  error: string | null;
  onBack: () => void;
  onAttempt: (via: "sso" | "password" | "demo") => void;
}) {
  const org = result.organization;
  const showSso = result.method === "sso" || result.method === "sso-or-password";
  const showPassword = result.method === "password" || result.method === "sso-or-password";

  return (
    <div className="flex flex-col" style={{ gap: 20 }}>
      <div className="flex flex-col" style={{ gap: 8 }}>
        <TextButton onClick={onBack}>
          <span className="flex items-center" style={{ gap: 5 }}>
            <ArrowLeft size={13} aria-hidden="true" /> Use a different email
          </span>
        </TextButton>
        <h1 style={{ fontFamily: FONT_DISPLAY, fontWeight: 200, fontSize: 26, lineHeight: "32px", margin: 0, color: "var(--strata-ink)" }}>
          {org ? org.name : "No organization found"}
        </h1>
        <span style={{ fontFamily: FONT_MONO, fontSize: 12, color: "var(--chip-color)" }}>{result.email}</span>
      </div>

      {result.notice && <Notice tone="warn">{result.notice}</Notice>}
      {result.blockedReason && <Notice tone="warn">{result.blockedReason}</Notice>}
      {error && <Notice tone="error">{error}</Notice>}

      {org && result.method === "sso" && (
        <div
          className="flex items-start"
          style={{ gap: 10, padding: "12px 14px", borderRadius: 6, background: "var(--chrome-bg)", border: HAIRLINE }}
        >
          <ShieldCheck size={16} aria-hidden="true" style={{ color: "#5BA834", flexShrink: 0, marginTop: 2 }} />
          <Label style={{ fontSize: 12, lineHeight: "18px" }}>
            {org.name} requires single sign-on. Password sign-in is disabled for this
            organization's domains.
          </Label>
        </div>
      )}

      {result.principal ? (
        <div className="flex flex-col" style={{ gap: 14 }}>
          {showSso && org && (
            <SolidButton onClick={() => onAttempt("sso")}>{ssoButtonLabel(org)}</SolidButton>
          )}

          {showSso && showPassword && (
            <div className="flex items-center" style={{ gap: 12 }}>
              <span style={{ flex: 1, height: 1, background: "var(--hairline)" }} />
              <Label style={{ fontSize: 11 }}>or</Label>
              <span style={{ flex: 1, height: 1, background: "var(--hairline)" }} />
            </div>
          )}

          {showPassword && (
            <form
              className="flex flex-col"
              style={{ gap: 12 }}
              onSubmit={(e) => { e.preventDefault(); onAttempt("password"); }}
            >
              <div className="flex flex-col" style={{ gap: 7 }}>
                <label
                  htmlFor="signin-password"
                  style={{ fontFamily: FONT_LABEL, fontSize: 11, letterSpacing: "0.6px", textTransform: "uppercase", color: "var(--chip-color)" }}
                >
                  Password
                </label>
                <input
                  id="signin-password"
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  autoComplete="current-password"
                  style={{
                    padding: "11px 14px", borderRadius: 4, border: HAIRLINE,
                    background: "var(--strata-panel)", color: "var(--strata-ink)",
                    fontFamily: FONT_LABEL, fontSize: 14, width: "100%",
                  }}
                />
              </div>
              <SolidButton tone="quiet" onClick={() => onAttempt("password")}>Sign in</SolidButton>
            </form>
          )}

          <MembershipPreview principalId={result.principal.id} />
        </div>
      ) : (
        <Notice>
          Pick one of the demo accounts below to continue.
        </Notice>
      )}

      <Notice tone="warn">
        Simulated. Domain routing, the verification gate and the SSO-required policy are all
        real logic, but no identity provider is contacted and no credential is verified.
      </Notice>
    </div>
  );
}

/** What this account will be able to reach — the multi-site model, made visible. */
function MembershipPreview({ principalId }: { principalId: string }) {
  const principal = PRINCIPALS.find((p) => p.id === principalId);
  const sites = useMemo(() => (principal ? sitesFor(principal) : []), [principal]);
  if (!principal || sites.length < 2) return null;

  return (
    <div className="flex flex-col" style={{ gap: 6, paddingTop: 4 }}>
      <Label style={{ fontSize: 11, letterSpacing: "0.6px", textTransform: "uppercase" }}>
        This account reaches {sites.length} sites
      </Label>
      <Label style={{ fontSize: 12, lineHeight: "18px" }}>
        {sites.map((s) => s.utilityName).join(" · ")} — one sign-in, switched from the header.
      </Label>
    </div>
  );
}

// ─── Demo accounts ───────────────────────────────────────────────────────────

function DemoAccounts({ onPick }: { onPick: (email: string) => void }) {
  return (
    <div className="flex flex-col" style={{ gap: 10, paddingTop: 8, borderTop: HAIRLINE }}>
      <Label style={{ fontSize: 11, letterSpacing: "0.6px", textTransform: "uppercase", paddingTop: 16 }}>
        Demo accounts
      </Label>
      <div className="flex flex-col" style={{ gap: 6 }}>
        {PRINCIPALS.map((p) => {
          const org = organizationById(p.organizationId);
          const siteCount = p.memberships.length;
          return (
            <button
              key={p.id}
              onClick={() => onPick(p.email)}
              className="flex items-center justify-between w-full"
              style={{
                gap: 12, padding: "10px 12px", borderRadius: 6, border: HAIRLINE,
                background: "var(--strata-panel)", textAlign: "left",
              }}
            >
              <span className="flex flex-col" style={{ gap: 2, minWidth: 0 }}>
                <span style={{ fontFamily: FONT_LABEL, fontSize: 13, color: "var(--strata-ink)" }}>
                  {p.name} — {p.jobTitle}
                </span>
                <span style={{ fontFamily: FONT_MONO, fontSize: 11, color: "var(--chip-color)" }}>
                  {p.email}
                </span>
              </span>
              <span className="flex flex-col items-end" style={{ gap: 2, flexShrink: 0 }}>
                <span style={{ fontSize: 11, color: "var(--chip-color)" }}>
                  {siteCount === 1 ? "1 site" : `${siteCount} sites`}
                </span>
                <span style={{ fontSize: 10, color: "var(--chip-color)" }}>
                  {org?.sso ? SSO_PROVIDER_LABEL[org.sso.provider] : "Password"}
                </span>
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
