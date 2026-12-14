"use client";
import { createContext, useState, useCallback, useEffect, useMemo } from "react";
import type { ReactNode } from "react";
import { useUser } from "@/context/UserContext";
import { goFetch } from "@/lib/goFetch";

type ReferralState = {
  myCode: string;
  referralCount: number;
  referredBy: string | null;
  generateCode: () => void;
  applyCode: (code: string) => Promise<boolean>;
  getShareUrl: () => string;
};

export const ReferralContext = createContext<ReferralState | null>(null);

type StoredReferralState = { myCode: string; referralCount: number; referredBy: string | null };

export function ReferralProvider({ children }: { children: ReactNode }) {
  // Default-init (SSR-safe); hydrated from localStorage, then replaced by the
  // server value once /api/referrals responds (the server is the source of
  // truth: codes are issued with the account and cannot change).
  const [state, setState] = useState<StoredReferralState>({ myCode: "", referralCount: 0, referredBy: null });
  const { user, isAuthenticated } = useUser();
  const { myCode, referralCount, referredBy } = state;

  useEffect(() => {
    try {
      const stored = localStorage.getItem("referral_data");
      if (stored) {
        const data = JSON.parse(stored) as Partial<StoredReferralState>;
        setState({
          myCode: typeof data.myCode === "string" ? data.myCode : "",
          referralCount: Number.isFinite(Number(data.referralCount)) ? Number(data.referralCount) : 0,
          referredBy: typeof data.referredBy === "string" ? data.referredBy : null,
        });
      }
    } catch {}
  }, []);

  // Server sync: codes and referred-by live on the Go backend now.
  useEffect(() => {
    if (!isAuthenticated) return;
    let cancelled = false;
    goFetch("/api/referrals")
      .then((r) => (r.ok ? r.json() : null))
      .then((data: { referral_code?: string; referred_by?: string } | null) => {
        if (cancelled || !data) return;
        setState((prev) => ({
          ...prev,
          myCode: data.referral_code || prev.myCode,
          referredBy: data.referred_by || null,
        }));
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [isAuthenticated, user?.username]);

  useEffect(() => {
    try { localStorage.setItem("referral_data", JSON.stringify(state)); } catch {}
  }, [state]);

  const generateCode = useCallback(() => {
    // Codes are issued automatically with the account; re-sync from the
    // server in case the local copy is stale.
    if (myCode) {
      window.dispatchEvent(new CustomEvent("notify", { detail: "You already have a referral code." }));
      return;
    }
    goFetch("/api/referrals")
      .then((r) => (r.ok ? r.json() : null))
      .then((data: { referral_code?: string } | null) => {
        if (data?.referral_code) {
          setState((prev) => ({ ...prev, myCode: data.referral_code! }));
          window.dispatchEvent(new CustomEvent("notify", { detail: "Referral code ready!" }));
        } else {
          window.dispatchEvent(new CustomEvent("notify", { detail: "Sign in to get a referral code." }));
        }
      })
      .catch(() => {
        window.dispatchEvent(new CustomEvent("notify", { detail: "Could not reach the server for your referral code." }));
      });
  }, [myCode]);

  const applyCode = useCallback(async (code: string): Promise<boolean> => {
    const normalized = code.trim().toUpperCase();
    if (!normalized) {
      window.dispatchEvent(new CustomEvent("notify", { detail: "Enter a referral code first." }));
      return false;
    }
    if (normalized === myCode) {
      window.dispatchEvent(new CustomEvent("notify", { detail: "You cannot use your own referral code." }));
      return false;
    }
    // The Go backend honors referral codes only at sign-up (both parties get
    // bonus points then), so there is nothing to apply post-signup.
    window.dispatchEvent(new CustomEvent("notify", { detail: "Referral codes are applied when creating an account via a referral link." }));
    return false;
  }, [myCode]);

  const getShareUrl = useCallback((): string => {
    if (typeof window === "undefined") return "";
    return `${window.location.origin}/signup?ref=${myCode}`;
  }, [myCode]);

  return (
    <ReferralContext.Provider value={useMemo(() => ({ myCode, referralCount, referredBy, generateCode, applyCode, getShareUrl }), [myCode, referralCount, referredBy, generateCode, applyCode, getShareUrl])}>
      {children}
    </ReferralContext.Provider>
  );
}
