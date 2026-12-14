"use client";
import { useCallback, useEffect, useState } from "react";
import Navbar from "@/components/Navbar";

// Public service status board. Each check hits a cheap proxied endpoint so
// the browser never needs direct access to backend ports:
//   products  -> Rust  :3002 via /api/health
//   orders    -> Go    :3003 via /api/inventory
//   auth      -> Java  :3001 via /api/auth/me (401 still means "up")
//   calculator-> C++   :8084 via /api/calc/evaluate
//   platform  -> Zig   :8090 via /api/zig/flags
type ServiceKey = "frontend" | "products" | "orders" | "auth" | "calculator" | "platform";

type ServiceCheck = {
  key: ServiceKey;
  label: string;
  detail: string;
  check: () => Promise<boolean>;
};

const EVAL_PAYLOAD = JSON.stringify({ expression: "1+1" });

const SERVICES: ServiceCheck[] = [
  { key: "frontend", label: "Frontend (Next.js)", detail: ":3000", check: async () => true },
  {
    key: "products",
    label: "Products (Rust)",
    detail: ":3002",
    check: async () => {
      const r = await fetch("/api/health", { cache: "no-store" });
      return r.ok;
    },
  },
  {
    key: "orders",
    label: "Orders (Go)",
    detail: ":3003",
    check: async () => {
      const r = await fetch("/api/inventory", { cache: "no-store" });
      return r.ok;
    },
  },
  {
    key: "auth",
    label: "Auth (Java)",
    detail: ":3001",
    check: async () => {
      const r = await fetch("/api/auth/me", { cache: "no-store" });
      // 401 = no session, but the service answered: it is up.
      return r.ok || r.status === 401 || r.status === 403;
    },
  },
  {
    key: "calculator",
    label: "Calculator (C++)",
    detail: ":8084",
    check: async () => {
      const r = await fetch("/api/calc/evaluate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: EVAL_PAYLOAD,
        cache: "no-store",
      });
      return r.ok;
    },
  },
  {
    key: "platform",
    label: "Platform (Zig)",
    detail: ":8090",
    check: async () => {
      const r = await fetch("/api/zig/flags", { cache: "no-store" });
      return r.ok;
    },
  },
];

type Status = "checking" | "up" | "down";
type Latencies = Partial<Record<ServiceKey, number>>;

export default function StatusPage() {
  const [statuses, setStatuses] = useState<Record<ServiceKey, Status>>(() => {
    const initial = {} as Record<ServiceKey, Status>;
    for (const s of SERVICES) initial[s.key] = "checking";
    return initial;
  });
  const [latencies, setLatencies] = useState<Latencies>({});
  const [lastChecked, setLastChecked] = useState<string | null>(null);

  const runChecks = useCallback(async () => {
    setStatuses(() => {
      const initial = {} as Record<ServiceKey, Status>;
      for (const s of SERVICES) initial[s.key] = "checking";
      return initial;
    });
    await Promise.all(
      SERVICES.map(async (service) => {
        const start = performance.now();
        let up = false;
        try {
          // A hung service must not hold the whole board open.
          up = await Promise.race([
            service.check(),
            new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 5000)),
          ]);
        } catch {
          up = false;
        }
        const elapsed = Math.round(performance.now() - start);
        setLatencies((prev) => ({ ...prev, [service.key]: elapsed }));
        setStatuses((prev) => ({ ...prev, [service.key]: up ? "up" : "down" }));
      })
    );
    setLastChecked(new Date().toLocaleTimeString());
  }, []);

  useEffect(() => {
    runChecks();
    const interval = setInterval(runChecks, 30000);
    return () => clearInterval(interval);
  }, [runChecks]);

  const allUp = SERVICES.every((s) => statuses[s.key] === "up");

  const badgeStyle = (status: Status): React.CSSProperties => ({
    background: status === "up" ? "rgba(0,255,65,0.15)" : status === "down" ? "rgba(255,68,68,0.15)" : "rgba(255,215,0,0.12)",
    color: status === "up" ? "var(--neon-green, #00ff41)" : status === "down" ? "#ff4444" : "#ffd700",
    padding: "4px 14px",
    borderRadius: 20,
    fontSize: 13,
    fontWeight: 600,
    whiteSpace: "nowrap",
  });

  return (
    <>
      <Navbar />
      <div className="container max-w-[768px] py-6">
        <div className="page-card">
          <div className="flex items-center justify-between mb-2 flex-wrap gap-2">
            <h2 className="mb-0">Service Status</h2>
            <span style={badgeStyle(allUp ? "up" : "checking")}>
              {allUp ? "All systems operational" : "Mixed availability"}
            </span>
          </div>
          <p className="text-sm opacity-60 mb-4">
            Live health of every Elite Tech Shop backend. Auto-refreshes every 30 seconds
            {lastChecked ? ` — last checked ${lastChecked}` : ""}.
          </p>

          <div className="flex flex-col gap-2">
            {SERVICES.map((service) => {
              const status = statuses[service.key];
              const latency = latencies[service.key];
              return (
                <div
                  key={service.key}
                  className="card"
                  style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "12px 16px", marginBottom: 0 }}
                >
                  <div>
                    <p style={{ fontWeight: 600, margin: 0 }}>{service.label}</p>
                    <p className="text-xs opacity-50" style={{ margin: 0 }}>{service.detail}</p>
                  </div>
                  <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
                    {status === "up" && latency !== undefined && (
                      <span className="text-xs opacity-60">{latency} ms</span>
                    )}
                    <span style={badgeStyle(status)}>
                      {status === "up" ? "Operational" : status === "down" ? "Down" : "Checking..."}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>

          <button className="btn btn-sm mt-4" onClick={runChecks}>Refresh now</button>
        </div>
      </div>
    </>
  );
}
