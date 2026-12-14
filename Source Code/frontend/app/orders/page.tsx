"use client";
import { useEffect, useState, useCallback, useMemo } from "react";
import { useCart } from "@/context/CartContext";
import { useUser } from "@/context/UserContext";
import OrderErrorBoundary from "@/components/OrderErrorBoundary";
import ReviewForm from "@/components/ReviewForm";
import Navbar from "@/components/Navbar";
import OrderPDF from "@/components/OrderPDF";
import { formatCurrency } from "@/lib/utils";

const statuses = [
  { label: "All Status", value: "all" },
  { label: "Processing", value: "processing" },
  { label: "Paid", value: "paid" },
  { label: "Shipped", value: "shipped" },
  { label: "In Transit", value: "in transit" },
  { label: "Delivered", value: "delivered" },
  { label: "Cancelled", value: "cancelled" },
];

type OrderItem = { id: number; title: string; price: number; currency: string; quantity: number };
type StatusEvent = { status: string; at: string };
type Order = { id: string; items: OrderItem[]; total: number; currency: string; date: string; user: string; status?: string; statusHistory?: StatusEvent[]; pointsRedeemed?: number; pointsEarned?: number; giftWrap?: boolean; giftMessage?: string };
type ReturnInfo = { id: string; order_id: string; status: string; reason?: string };

// Must match ELITE_CANCEL_WINDOW_MINUTES on the Go backend (default 15).
const CANCEL_WINDOW_MINUTES = 15;

// Canonical pipeline used to draw the tracking timeline; events outside it
// (cancelled, payment_failed) are rendered as terminal outliers.
const TRACKING_PIPELINE = ["processing", "paid", "shipped", "in transit", "delivered"];

const STATUS_STYLES: Record<string, { label: string; color: string }> = {
  pending: { label: "Pending", color: "#ffd700" },
  processing: { label: "Processing", color: "#ffd700" },
  paid: { label: "Paid", color: "#00d4ff" },
  shipped: { label: "Shipped", color: "#00d4ff" },
  "in transit": { label: "In Transit", color: "#A020F0" },
  delivered: { label: "Delivered", color: "#00ff41" },
  cancelled: { label: "Cancelled", color: "#ff4444" },
  payment_failed: { label: "Payment Failed", color: "#ff4444" },
};

function getStatusInfo(order: Order): { label: string; color: string } {
  // Prefer the server's real status; only fall back to the age heuristic
  // for legacy orders that predate the status field.
  const key = order.status?.toLowerCase();
  if (key && STATUS_STYLES[key]) return STATUS_STYLES[key];
  if (key) return { label: order.status as string, color: "#00d4ff" };
  if (order.date) {
    const orderDate = new Date(order.date);
    if (!Number.isNaN(orderDate.getTime())) {
      const now = new Date();
      const daysDiff = Math.floor((now.getTime() - orderDate.getTime()) / (1000 * 60 * 60 * 24));
      if (daysDiff <= 1) return { label: "Processing", color: "#ffd700" };
      if (daysDiff <= 3) return { label: "Shipped", color: "#00d4ff" };
      if (daysDiff <= 7) return { label: "In Transit", color: "#A020F0" };
      return { label: "Delivered", color: "#00ff41" };
    }
  }
  return { label: "Processing", color: "#ffd700" };
}

function formatDate(value: string): string {
  if (!value) return "Date unavailable";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleDateString();
}

function formatTimestamp(value: string): string {
  const date = new Date(value);
  if (!value || Number.isNaN(date.getTime())) return "";
  return date.toLocaleString();
}

// Visual tracking timeline: renders the canonical pipeline up to (and
// including) the current status, plus any out-of-pipeline events the server
// recorded (cancelled / payment_failed). Falls back to the raw history when
// the status doesn't map onto the pipeline.
function OrderTimeline({ order }: { order: Order }) {
  const history = Array.isArray(order.statusHistory) ? order.statusHistory : [];
  const statusKey = order.status?.toLowerCase() ?? "";
  const reached = TRACKING_PIPELINE.indexOf(statusKey);
  const seen = new Set<string>();

  const events: { label: string; at: string; state: "done" | "current" }[] = [];
  if (reached >= 0) {
    for (let i = 0; i <= reached; i++) {
      const step = TRACKING_PIPELINE[i];
      const event = [...history].reverse().find((e) => e.status.toLowerCase() === step);
      events.push({
        label: STATUS_STYLES[step]?.label ?? step,
        at: event?.at ?? "",
        state: i === reached ? "current" : "done",
      });
      seen.add(step);
    }
  }
  for (const event of history) {
    const key = event.status.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      events.push({ label: STATUS_STYLES[key]?.label ?? event.status, at: event.at, state: "current" });
    }
  }
  if (events.length === 0) {
    return <p className="text-xs opacity-50">No tracking history for this order.</p>;
  }

  return (
    <ol style={{ listStyle: "none", margin: "8px 0 0", padding: 0 }}>
      {events.map((event, idx) => (
        <li key={`${event.label}-${idx}`} style={{ display: "flex", gap: 10, padding: "4px 0", alignItems: "baseline" }}>
          <span
            aria-hidden
            style={{
              width: 8, height: 8, borderRadius: "50%", flexShrink: 0, transform: "translateY(-1px)",
              background: event.state === "current" ? "var(--accent, #00d4ff)" : "var(--neon-green, #00ff41)",
              boxShadow: event.state === "current" ? "0 0 8px var(--accent, #00d4ff)" : "none",
            }}
          />
          <span className="text-sm" style={{ fontWeight: event.state === "current" ? 700 : 400 }}>
            {event.label}
          </span>
          {event.at && <span className="text-xs opacity-50">{formatTimestamp(event.at)}</span>}
        </li>
      ))}
    </ol>
  );
}

function OrderCard({ order, returnInfo, onReturnRequested }: { order: Order; returnInfo?: ReturnInfo; onReturnRequested: () => void }) {
  const cartCtx = useCart();
  const totalLabel = formatCurrency(order.total, order.currency);
  const status = getStatusInfo(order);
  const [showReview, setShowReview] = useState(false);
  const [showTracking, setShowTracking] = useState(false);
  const [showReturnForm, setShowReturnForm] = useState(false);
  const [returnReason, setReturnReason] = useState("");
  const [cancelling, setCancelling] = useState(false);

  const statusKey = order.status?.toLowerCase() ?? "";
  const withinCancelWindow = (() => {
    const created = new Date(order.date).getTime();
    if (Number.isNaN(created)) return false;
    return Date.now() - created < CANCEL_WINDOW_MINUTES * 60 * 1000;
  })();
  const canCancel = statusKey === "processing" && withinCancelWindow;
  const canReturn = (statusKey === "shipped" || statusKey === "in transit" || statusKey === "delivered") && !returnInfo;

  const handleCancel = useCallback(async () => {
    setCancelling(true);
    try { await cartCtx.cancelOrder(order.id); } finally { setCancelling(false); }
  }, [cartCtx, order.id]);

  const handleReturnSubmit = useCallback(async () => {
    const reason = returnReason.trim();
    if (!reason) return;
    try {
      const { goFetch } = await import("@/lib/goFetch");
      const res = await goFetch("/api/returns", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ order_id: order.id, reason }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        window.dispatchEvent(new CustomEvent("notify", { detail: (data as { error?: string }).error || "Failed to request return." }));
        return;
      }
      window.dispatchEvent(new CustomEvent("notify", { detail: "Return requested. Track it below." }));
      setShowReturnForm(false);
      onReturnRequested();
    } catch {
      window.dispatchEvent(new CustomEvent("notify", { detail: "Failed to request return." }));
    }
  }, [order.id, returnReason, onReturnRequested]);

  return (
    <div>
      <div className="card mb-3">
        <div className="flex items-center justify-between mb-2">
          <div>
            <p className="font-bold text-sm">Order #{order.id.toString().slice(-8)}</p>
            <p className="text-xs opacity-60">{formatDate(order.date)}</p>
          </div>
          <span className="badge" style={{
            background: status.label === "Delivered" ? "rgba(0,255,65,0.15)" : status.label === "Processing" ? "rgba(255,215,0,0.15)" : "rgba(0,212,255,0.15)",
            color: status.label === "Delivered" ? "var(--neon-green)" : status.label === "Processing" ? "#ffd700" : "var(--neon-cyan)"
          }}>{status.label}</span>
        </div>
        {order.items.length > 0 ? (
          <div className="flex flex-col gap-1 mb-2">
            {order.items.map((item, idx) => {
              const itemTotal = item.price * item.quantity;
              const itemLabel = formatCurrency(itemTotal, item.currency || order.currency);
              return (
                  <div key={item.id || idx} className="flex items-center justify-between text-sm border-b pb-1" style={{ borderColor: "var(--border, #e5e4e7)" }}>
                  <p>{item.title} x {item.quantity}</p>
                  <p className="font-semibold">{itemLabel}</p>
                </div>
              );
            })}
          </div>
        ) : <p className="text-sm opacity-50">No items recorded for this order.</p>}
        <div className="flex items-center justify-between">
          <p className="font-bold">Total: {totalLabel}</p>
          <div className="flex gap-2">
            <OrderPDF order={order} />
            <button className="btn btn-xs btn-outline-brand" onClick={() => setShowTracking(!showTracking)}>
              {showTracking ? "Hide tracking" : "Track order"}
            </button>
            {canCancel && (
              <button className="btn btn-xs btn-outline-danger" onClick={handleCancel} disabled={cancelling}>
                {cancelling ? "Cancelling..." : "Cancel"}
              </button>
            )}
            {canReturn && (
              <button className="btn btn-xs btn-outline-brand" onClick={() => setShowReturnForm(!showReturnForm)}>
                {showReturnForm ? "Close" : "Return"}
              </button>
            )}
            <button className="btn btn-xs btn-outline-brand" onClick={() => setShowReview(!showReview)}>
              {showReview ? "Cancel" : "Review"}
            </button>
          </div>
        </div>
        {returnInfo && (
          <p className="text-xs" style={{ color: "var(--accent, #00d4ff)", marginTop: 8 }}>
            Return {returnInfo.id} — status: {returnInfo.status}
          </p>
        )}
        {order.giftWrap && order.giftMessage && (
          <p className="text-xs opacity-70" style={{ marginTop: 8 }}>Gift message: “{order.giftMessage}”</p>
        )}
        {showReturnForm && (
          <div className="mt-3" style={{ borderTop: "1px solid var(--border, #e5e4e7)", paddingTop: 8 }}>
            <p className="text-xs font-bold uppercase tracking-wide opacity-60 mb-1">Request a return</p>
            <textarea
              value={returnReason}
              onChange={(e) => setReturnReason(e.target.value.slice(0, 500))}
              rows={2}
              placeholder="Tell us why you're returning this order..."
              style={{ width: "100%", padding: 8, fontSize: 13, background: "var(--bg, rgba(255,255,255,0.06))", border: "1px solid var(--border, rgba(255,255,255,0.15))", borderRadius: 8, color: "var(--text, #e0e0e0)", fontFamily: "inherit", marginBottom: 8 }}
            />
            <button className="btn btn-xs btn-brand" onClick={handleReturnSubmit} disabled={!returnReason.trim()}>
              Submit return request
            </button>
          </div>
        )}
        {showTracking && (
          <div className="mt-3" style={{ borderTop: "1px solid var(--border, #e5e4e7)", paddingTop: 8 }}>
            <p className="text-xs font-bold uppercase tracking-wide opacity-60 mb-1">Tracking</p>
            <OrderTimeline order={order} />
            {(order.pointsRedeemed ?? 0) > 0 && (
              <p className="text-xs opacity-60" style={{ marginTop: 6 }}>
                Loyalty points redeemed: {order.pointsRedeemed}
                {typeof order.pointsEarned === "number" ? ` · Earned: ${order.pointsEarned}` : ""}
              </p>
            )}
          </div>
        )}
        {showReview && order.items.length > 0 && (
          <div className="mt-3">
            <ReviewForm productId={order.items[0].id} author={order.user} onSubmitted={() => setShowReview(false)} />
          </div>
        )}
      </div>
    </div>
  );
}

function OrderHistoryContent() {
  const cartCtx = useCart();
  const userCtx = useUser();
  const [error, setError] = useState<string | null>(null);
  const [filterStatus, setFilterStatus] = useState<string>("all");
  const [searchTerm, setSearchTerm] = useState("");
  const [returns, setReturns] = useState<ReturnInfo[]>([]);
  const username = userCtx.user?.username ?? null;

  const loadOrders = useCallback(() => {
    if (!username) return;
    setError(null);
    cartCtx.loadOrdersForUser(username);
  }, [username, cartCtx]);

  const loadReturns = useCallback(async () => {
    if (!username) return;
    try {
      const { goFetch } = await import("@/lib/goFetch");
      const res = await goFetch("/api/returns");
      if (!res.ok) return;
      const data = await res.json();
      setReturns(Array.isArray(data) ? data : []);
    } catch {}
  }, [username]);

  const [ordersLoaded, setOrdersLoaded] = useState(false);

  useEffect(() => {
    if (!ordersLoaded) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- loadOrders triggers state update internally via cart context
      loadOrders();
      loadReturns();
      setOrdersLoaded(true);
    }
  }, [loadOrders, loadReturns, ordersLoaded]);

  const userOrders: Order[] = useMemo(() => {
    const raw = cartCtx.orders;
    return Array.isArray(raw) ? raw : [];
  }, [cartCtx.orders]);

  const returnsByOrder = useMemo(() => {
    const map = new Map<string, ReturnInfo>();
    for (const ret of returns) map.set(ret.order_id, ret);
    return map;
  }, [returns]);

  const filteredOrders = useMemo(() => {
    return userOrders.filter((order) => {
      if (filterStatus !== "all") { const status = getStatusInfo(order).label.toLowerCase(); if (status !== filterStatus) return false; }
      if (searchTerm) {
        const q = searchTerm.toLowerCase();
        const matchesItem = order.items.some((item) => item.title.toLowerCase().includes(q));
        if (!matchesItem && !order.id.toString().includes(q)) return false;
      }
      return true;
    });
  }, [userOrders, filterStatus, searchTerm]);

  if (!username) return <div><h2>Order History</h2><p>Please login to view your orders.</p></div>;
  if (error) return <div><h2>Order History</h2><p style={{ color: "#ff4444" }}>{error}</p><button className="btn btn-sm" onClick={loadOrders}>Retry</button></div>;

  return (
    <div>
      <h2 className="mb-2">Order History</h2>
      <p className="text-sm opacity-60 mb-4">{userOrders.length} order{userOrders.length !== 1 ? "s" : ""} found</p>

      <div className="flex items-center gap-3 mb-4 flex-wrap">
        <input className="input max-w-[300px]" placeholder="Search orders..." value={searchTerm} onChange={(e) => setSearchTerm(e.target.value)} />
        <select className="select" value={filterStatus} onChange={(e) => setFilterStatus(e.target.value)}>
          {statuses.map((item) => (
            <option key={item.value} value={item.value}>{item.label}</option>
          ))}
        </select>
      </div>

      {filteredOrders.length === 0 ? (
        <p>{searchTerm || filterStatus !== "all" ? "No orders match your filters." : "No orders yet. Start shopping!"}</p>
      ) : (
        <div className="flex flex-col gap-0">
          {filteredOrders.map((order) => (
            <OrderErrorBoundary key={order.id} fallbackMessage="This order could not be displayed." onReset={loadOrders}>
              <OrderCard order={order} returnInfo={returnsByOrder.get(order.id)} onReturnRequested={loadReturns} />
            </OrderErrorBoundary>
          ))}
        </div>
      )}
    </div>
  );
}

export default function OrderHistory() {
  return (
    <>
      <Navbar />
      <div className="container max-w-[768px] py-6">
        <div className="page-card">
          <OrderErrorBoundary fallbackMessage="Order History failed to load. Please try again.">
            <OrderHistoryContent />
          </OrderErrorBoundary>
        </div>
      </div>
    </>
  );
}
