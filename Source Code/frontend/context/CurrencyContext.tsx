"use client";
import { createContext, useContext, useEffect, useMemo, useState, useCallback } from "react";
import type { ReactNode } from "react";

// Static FX table, USD-based. The shop's catalog prices are stored in USD;
// display currencies are converted at these fixed rates for the demo.
export const FX_RATES: Record<string, number> = {
  USD: 1,
  EUR: 0.92,
  GBP: 0.79,
  JPY: 149.5,
  INR: 83.2,
};

export const CURRENCY_SYMBOLS: Record<string, string> = {
  USD: "$",
  EUR: "\u20AC",
  GBP: "\u00A3",
  JPY: "\u00A5",
  INR: "\u20B9",
};

export type CurrencyCode = keyof typeof FX_RATES | string;

type CurrencyContextType = {
  currency: string;
  setCurrency: (code: string) => void;
  /** Convert a USD amount into the selected currency and format it. */
  format: (usdAmount: number) => string;
  /** Convert a USD amount into the selected currency, unformatted. */
  convert: (usdAmount: number) => number;
};

const CurrencyContext = createContext<CurrencyContextType | null>(null);

const STORAGE_KEY = "elite_currency";

export function CurrencyProvider({ children }: { children: ReactNode }) {
  const [currency, setCurrencyState] = useState<string>("USD");

  useEffect(() => {
    try {
      const saved = window.localStorage.getItem(STORAGE_KEY);
      if (saved && FX_RATES[saved]) setCurrencyState(saved);
    } catch {}
  }, []);

  const setCurrency = useCallback((code: string) => {
    if (!FX_RATES[code]) return;
    setCurrencyState(code);
    try { window.localStorage.setItem(STORAGE_KEY, code); } catch {}
  }, []);

  const convert = useCallback(
    (usdAmount: number) => {
      const rate = FX_RATES[currency] ?? 1;
      const value = usdAmount * rate;
      // JPY has no minor unit; everything else keeps 2 decimals.
      return currency === "JPY" ? Math.round(value) : Math.round(value * 100) / 100;
    },
    [currency]
  );

  const format = useCallback(
    (usdAmount: number) => {
      const value = convert(usdAmount);
      const symbol = CURRENCY_SYMBOLS[currency] ?? "";
      const formatted = value.toLocaleString(undefined, {
        minimumFractionDigits: currency === "JPY" ? 0 : 2,
        maximumFractionDigits: currency === "JPY" ? 0 : 2,
      });
      return `${symbol}${formatted} ${currency === "USD" ? "" : currency}`.trim();
    },
    [convert, currency]
  );

  const value = useMemo(() => ({ currency, setCurrency, format, convert }), [currency, setCurrency, format, convert]);

  return <CurrencyContext.Provider value={value}>{children}</CurrencyContext.Provider>;
}

const FALLBACK: CurrencyContextType = {
  currency: "USD",
  setCurrency: () => {},
  format: (usdAmount: number) => `$${usdAmount.toFixed(2)}`,
  convert: (usdAmount: number) => usdAmount,
};

export function useCurrency() {
  return useContext(CurrencyContext) ?? FALLBACK;
}
