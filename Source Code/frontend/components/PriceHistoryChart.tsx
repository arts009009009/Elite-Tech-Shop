"use client";
import { useEffect, useMemo, useState } from "react";
import { formatCurrency } from "@/lib/utils";

type PricePoint = { date: string; price: number };
type PriceHistory = {
  product_id: number;
  currency: string;
  current: number;
  lowest_30d: number;
  points: PricePoint[];
};

const CHART_W = 560;
const CHART_H = 120;
const PAD = 6;

// Inline SVG sparkline of the 30-day price series; keeps the product page
// dependency-free (no chart library).
export default function PriceHistoryChart({ productId }: { productId: number }) {
  const [history, setHistory] = useState<PriceHistory | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    fetch(`/api/products/${productId}/price-history`)
      .then((r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.json();
      })
      .then((data: PriceHistory) => {
        if (cancelled) return;
        if (data && Array.isArray(data.points) && data.points.length > 0) setHistory(data);
        else setFailed(true);
      })
      .catch(() => { if (!cancelled) setFailed(true); });
    return () => { cancelled = true; };
  }, [productId]);

  const path = useMemo(() => {
    if (!history) return null;
    const prices = history.points.map((p) => p.price);
    const min = Math.min(...prices);
    const max = Math.max(...prices);
    const span = max - min || 1;
    const stepX = (CHART_W - PAD * 2) / Math.max(1, history.points.length - 1);
    const coords = history.points.map((p, i) => {
      const x = PAD + i * stepX;
      const y = PAD + (1 - (p.price - min) / span) * (CHART_H - PAD * 2);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    });
    return {
      line: `M${coords.join("L")}`,
      area: `M${PAD},${CHART_H - PAD}L${coords.join("L")}L${(CHART_W - PAD).toFixed(1)},${CHART_H - PAD}Z`,
      min,
      max,
    };
  }, [history]);

  if (failed) return null;
  if (!history || !path) {
    return <div style={{ height: CHART_H, display: "flex", alignItems: "center", justifyContent: "center" }}><div className="spinner" /></div>;
  }

  const isLowest = history.current <= history.lowest_30d;

  return (
    <div>
      {isLowest && (
        <span
          className="badge"
          style={{
            background: "rgba(0,255,65,0.15)",
            color: "var(--neon-green, #00ff41)",
            marginBottom: 10,
            display: "inline-block",
          }}
        >
          Lowest price in 30 days
        </span>
      )}
      <svg
        viewBox={`0 0 ${CHART_W} ${CHART_H}`}
        style={{ width: "100%", height: CHART_H, display: "block" }}
        role="img"
        aria-label={`Price history for the last 30 days, between ${formatCurrency(history.lowest_30d)} and ${formatCurrency(path.max)}`}
      >
        <path d={path.area} fill="var(--accent, #00d4ff)" opacity="0.12" />
        <path d={path.line} fill="none" stroke="var(--accent, #00d4ff)" strokeWidth="2" />
      </svg>
      <div style={{ display: "flex", justifyContent: "space-between", fontSize: 12, opacity: 0.6 }}>
        <span>{history.points[0].date}</span>
        <span>
          30-day low: <strong style={{ color: "var(--accent, #00d4ff)" }}>{formatCurrency(history.lowest_30d, history.currency)}</strong>
        </span>
        <span>Today: {formatCurrency(history.current, history.currency)}</span>
      </div>
    </div>
  );
}
