"use client";
import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { useCart } from "@/context/CartContext";
import { useDiscount } from "@/context/DiscountContext";
import { useUser } from "@/context/UserContext";
import { useInventory } from "@/context/InventoryContext";
import { useRewards } from "@/context/RewardsContext";
import { useCurrency } from "@/context/CurrencyContext";
import { zigPlatform } from "@/lib/zig-platform";
import Navbar from "@/components/Navbar";
import OneTapPayment from "@/components/OneTapPayment";

// Must match GiftWrapFee in the Go backend; the server recomputes it anyway.
const GIFT_WRAP_FEE = 4.99;

const checkoutCss = `
  .co-page { padding: 24px 16px 120px; max-width: 768px; margin: 0 auto; }
  .co-card {
    background: var(--card-bg, rgba(15,15,30,0.92));
    border: 1px solid var(--border, rgba(255,255,255,0.08));
    border-radius: 12px;
    padding: 20px;
    backdrop-filter: blur(12px);
    -webkit-backdrop-filter: blur(12px);
  }
  .co-item {
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 12px;
    border-bottom: 1px solid var(--border, rgba(255,255,255,0.06));
  }
  .co-item:last-child { border-bottom: none; }
  .co-item-title { font-weight: 600; font-size: 14px; }
  .co-item-detail { font-size: 13px; opacity: 0.7; }
  .co-item-price { font-weight: 700; font-size: 15px; white-space: nowrap; }
  .co-summary-row {
    display: flex;
    justify-content: space-between;
    padding: 8px 0;
    font-size: 14px;
  }
  .co-summary-total {
    display: flex;
    justify-content: space-between;
    padding: 12px 0 0;
    font-size: 18px;
    font-weight: 700;
    border-top: 1px solid var(--border, rgba(255,255,255,0.1));
    margin-top: 8px;
  }
  .co-discount-row {
    display: flex;
    gap: 8px;
    margin-top: 8px;
  }
  .co-discount-input {
    flex: 1;
    padding: 10px 14px;
    font-size: 14px;
    background: var(--bg, rgba(255,255,255,0.06));
    border: 1px solid var(--border, rgba(255,255,255,0.15));
    border-radius: 8px;
    color: var(--text, #e0e0e0);
    font-family: inherit;
    outline: none;
    text-transform: uppercase;
    letter-spacing: 1px;
  }
  .co-discount-input:focus { border-color: var(--accent, #00d4ff); }
  .co-discount-btn {
    padding: 10px 20px;
    background: transparent;
    border: 1px solid var(--accent, #00d4ff);
    color: var(--accent, #00d4ff);
    border-radius: 8px;
    font-size: 14px;
    font-weight: 600;
    cursor: pointer;
    white-space: nowrap;
    transition: background 0.2s;
  }
  .co-discount-btn:hover { background: rgba(0,212,255,0.1); }
  .co-apply-btn {
    width: 100%;
    padding: 16px;
    background: var(--accent, #00d4ff);
    color: #fff;
    border: none;
    border-radius: 10px;
    font-size: 16px;
    font-weight: 700;
    cursor: pointer;
    text-transform: uppercase;
    letter-spacing: 1px;
    transition: filter 0.2s;
    min-height: 52px;
  }
  .co-apply-btn:hover { filter: brightness(1.1); }
  .co-apply-btn:disabled { opacity: 0.5; cursor: not-allowed; }
  .co-section-title {
    font-size: 16px;
    font-weight: 700;
    margin: 0 0 12px;
    color: var(--text-h, var(--text, #e0e0e0));
  }
  .co-empty {
    text-align: center;
    padding: 48px 20px;
    color: var(--text, #888);
  }
  .co-empty-title { font-size: 18px; font-weight: 600; margin-bottom: 8px; }
  .co-login-note {
    padding: 12px 16px;
    background: rgba(255,200,0,0.08);
    border: 1px solid rgba(255,200,0,0.2);
    border-radius: 8px;
    font-size: 13px;
    color: #ffc800;
    margin-bottom: 16px;
  }
  .co-discount-success {
    padding: 8px 12px;
    background: rgba(0,255,65,0.05);
    border-radius: 8px;
    font-size: 13px;
    color: var(--neon-green);
    margin-top: 8px;
    display: flex;
    align-items: center;
    justify-content: space-between;
  }
  .co-points-note {
    font-size: 12px;
    opacity: 0.5;
    text-align: right;
    margin-top: 4px;
  }
  @media (min-width: 769px) {
    .co-page { padding: 32px 24px 48px; }
  }
  .light-mode .co-card {
    background: rgba(255,255,255,0.95);
    border-color: rgba(0,0,0,0.08);
    backdrop-filter: none;
    -webkit-backdrop-filter: none;
    box-shadow: 0 2px 12px rgba(0,0,0,0.06);
  }
  .light-mode .co-discount-input {
    background: #fff;
    border-color: #ddd;
    color: #1a1a2e;
  }
`;

export default function Checkout() {
  const cartCtx = useCart();
  const userCtx = useUser();
  const { appliedCode, discountAmount, discountLabel, applyCode, removeDiscount, availableCodes } = useDiscount();
  const { points: rewardPoints } = useRewards();
  const { initializeStock } = useInventory();
  const { format: fmt } = useCurrency();
  const router = useRouter();
  const [discountInput, setDiscountInput] = useState("");
  const [discountError, setDiscountError] = useState("");
  const [pointsInput, setPointsInput] = useState("");
  const [placing, setPlacing] = useState(false);
  const [orderId, setOrderId] = useState<string | null>(null);
  const [createdTotal, setCreatedTotal] = useState(0);
  const [createdCurrency, setCreatedCurrency] = useState("USD");
  // Gift options (F6)
  const [giftWrap, setGiftWrap] = useState(false);
  const [giftMessage, setGiftMessage] = useState("");
  // Step-up MFA at checkout (F5): enforced when the Zig feature flag is on
  // and the shopper is signed in.
  const [stepUpRequired, setStepUpRequired] = useState(false);
  const [mfaCode, setMfaCode] = useState("");

  useEffect(() => {
    let cancelled = false;
    zigPlatform.flagCheck("checkout_step_up_mfa", userCtx.user?.username)
      .then((res) => res.json())
      .then((json: { enabled?: boolean }) => {
        if (!cancelled) setStepUpRequired(Boolean(json.enabled) && Boolean(userCtx.user));
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [userCtx.user]);

  const subtotal = cartCtx.cart.reduce((sum, item) => sum + item.price * item.quantity, 0) || 0;
  const total = Math.max(0, subtotal - discountAmount + (giftWrap ? GIFT_WRAP_FEE : 0));
  // Loyalty redemption: 100 points = 1 currency unit, capped by both the
  // balance and the order value. Only signed-in users have a balance.
  const maxRedeemable = userCtx.user ? Math.max(0, Math.min(rewardPoints, Math.floor(total * 100))) : 0;
  const pointsRedeeming = Math.max(0, Math.min(Math.trunc(Number(pointsInput) || 0), maxRedeemable));
  const pointsValue = pointsRedeeming / 100;
  const finalTotal = Math.max(0, total - pointsValue);

  const handleRedeemMax = useCallback(() => {
    setPointsInput(String(maxRedeemable));
  }, [maxRedeemable]);

  const syncRewardsFromServer = useCallback(async () => {
    if (!userCtx.user) return;
    try {
      const { goFetch } = await import("@/lib/goFetch");
      const res = await goFetch("/api/rewards");
      if (!res.ok) return;
      const data = await res.json();
      window.dispatchEvent(new CustomEvent("rewards-sync", {
        detail: { points: data.points, lifetime: data.lifetime, redeemed: data.redeemed },
      }));
    } catch {}
  }, [userCtx.user]);

  const handleApplyDiscount = useCallback(async () => {
    const code = discountInput.trim();
    if (!code) return;
    const success = await applyCode(code, subtotal);
    if (success) { setDiscountInput(""); setDiscountError(""); window.dispatchEvent(new CustomEvent("notify", { detail: "Discount applied!" })); }
    else { setDiscountError("Invalid or expired code. Check minimum purchase requirement."); }
  }, [discountInput, subtotal, applyCode]);

  const handleCheckout = useCallback(async () => {
    if (placing) return;
    if (!userCtx.user && !cartCtx.cart.length) {
      window.dispatchEvent(new CustomEvent("notify", { detail: "Your cart is empty!" }));
      return;
    }
    setPlacing(true);
    try {
      if (stepUpRequired) {
        try {
          const res = await zigPlatform.mfaVerify(mfaCode);
          const json = await res.json();
          if (!json.valid) {
            window.dispatchEvent(new CustomEvent("notify", { detail: "Invalid authentication code." }));
            return;
          }
        } catch {
          window.dispatchEvent(new CustomEvent("notify", { detail: "Could not verify your authentication code." }));
          return;
        }
      }
      const result = await cartCtx.placeOrder(
        userCtx.user?.username ?? null,
        appliedCode || undefined,
        pointsRedeeming || undefined,
        { giftWrap, giftMessage: giftMessage.slice(0, 500) },
      );
      if (!result.success || !result.order) {
        // placeOrder already notified; keep the user on this page.
        return;
      }
      const order = result.order;
      initializeStock(cartCtx.cart.map((item) => item.id));
      setOrderId(order.id);
      setCreatedTotal(order.total);
      setCreatedCurrency(order.currency || "USD");
      if (userCtx.user) {
        // The backend already applied redemption + earnings to the balance;
        // sync the local context with the server's authoritative numbers.
        await syncRewardsFromServer();
        const earnedPoints = order.pointsEarned ?? Math.round(order.total);
        window.dispatchEvent(new CustomEvent("notify", { detail: `Order created! Pay now or later. Earned ${earnedPoints} rewards points.` }));
      } else {
        window.dispatchEvent(new CustomEvent("notify", { detail: "Order placed as guest! Sign up to keep your order history." }));
      }
    } finally {
      setPlacing(false);
    }
  }, [cartCtx, userCtx, appliedCode, pointsRedeeming, initializeStock, placing, syncRewardsFromServer, stepUpRequired, mfaCode, giftWrap, giftMessage]);

  const handlePaymentSuccess = useCallback((paymentId: string) => {
    window.dispatchEvent(new CustomEvent("notify", { detail: `Payment successful! ID: ${paymentId}` }));
    if (orderId) cartCtx.markOrderPaid(orderId, paymentId);
    router.push("/orders");
  }, [cartCtx, orderId, router]);

  const handlePaymentError = useCallback((error: string) => {
    window.dispatchEvent(new CustomEvent("notify", { detail: `Payment failed: ${error}` }));
  }, []);

  const handlePayLater = useCallback(() => {
    router.push("/orders");
  }, [router]);

  return (
    <>
      <Navbar />
      <style>{checkoutCss}</style>
      <div className="co-page">
        <h2 style={{ fontSize: 24, fontWeight: 700, marginBottom: 20, color: "var(--text-h, var(--text, #e0e0e0))" }}>
          Checkout
        </h2>

        {!userCtx.user && (
          <div className="co-login-note">
            Checking out as a guest — your order and cart merge automatically when you sign up afterwards.
          </div>
        )}

        {/* Two-step checkout: after the order is created the cart is empty,
            so the Quick Pay / Pay-later step must live OUTSIDE the
            cart-empty ternary — otherwise it unmounts the instant the order
            succeeds and the user can never pay. */}
        {orderId ? (
          <div className="co-card">
            <h3 className="co-section-title">Quick Pay — Order {orderId}</h3>
            <OneTapPayment
              amount={createdTotal}
              currency={createdCurrency}
              orderId={orderId}
              onSuccess={handlePaymentSuccess}
              onError={handlePaymentError}
            />
            <button
              onClick={handlePayLater}
              style={{ width: "100%", marginTop: 12, padding: 12, background: "transparent", border: "1px solid var(--border, rgba(255,255,255,0.2))", color: "var(--text, #e0e0e0)", borderRadius: 10, fontSize: 14, cursor: "pointer" }}
            >
              Pay later
            </button>
          </div>
        ) : cartCtx.cart.length === 0 ? (
          <div className="co-card co-empty">
            <p className="co-empty-title">Your cart is empty</p>
            <p>Add some products to get started.</p>
          </div>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
            <div className="co-card">
              <h3 className="co-section-title">Order Items ({cartCtx.cart.length})</h3>
              {cartCtx.cart.map((item) => (
                <div key={item.id} className="co-item">
                  <div style={{ flex: 1 }}>
                    <p className="co-item-title">{item.title}</p>
                    <p className="co-item-detail">
                      {item.quantity} x {fmt(item.price)}
                    </p>
                  </div>
                  <p className="co-item-price" style={{ color: "var(--accent, #00d4ff)" }}>
                    {fmt(item.price * item.quantity)}
                  </p>
                </div>
              ))}
            </div>

            <div className="co-card">
              <h3 className="co-section-title">Discount Code</h3>
              <div className="co-discount-row">
                <input
                  className="co-discount-input"
                  value={discountInput}
                  onChange={(e) => setDiscountInput(e.target.value.toUpperCase())}
                  placeholder="Enter code..."
                  onKeyDown={(e) => e.key === "Enter" && handleApplyDiscount()}
                />
                <button className="co-discount-btn" onClick={handleApplyDiscount}>Apply</button>
              </div>
              {discountError && <p style={{ color: "#ff4444", fontSize: 12, marginTop: 8 }}>{discountError}</p>}
              {appliedCode && (
                <div className="co-discount-success">
                  <span>{appliedCode}: {discountLabel}</span>
                  <button onClick={removeDiscount} style={{ background: "none", border: "none", color: "inherit", cursor: "pointer", fontSize: 16 }}>&#10005;</button>
                </div>
              )}
              <details style={{ marginTop: 12, fontSize: 12 }}>
                <summary style={{ cursor: "pointer", opacity: 0.6 }}>Available codes</summary>
                <div style={{ marginTop: 8 }}>
                  {availableCodes.map((c) => (
                    <div key={c.code} style={{ display: "flex", justifyContent: "space-between", padding: "4px 0" }}>
                      <span style={{ fontWeight: 600 }}>{c.code}</span>
                      <span>{c.type === "percentage" ? `${c.value}% off` : `$${c.value} off`}</span>
                    </div>
                  ))}
                </div>
              </details>
            </div>

            <div className="co-card">
              <h3 className="co-section-title">Loyalty Points</h3>
              {userCtx.user && maxRedeemable > 0 ? (
                <>
                  <p style={{ fontSize: 13, margin: "0 0 8px" }}>
                    Balance: <strong style={{ color: "var(--accent, #00d4ff)" }}>{rewardPoints}</strong> points
                    (100 pts = {fmt(1)})
                  </p>
                  <div className="co-discount-row">
                    <input
                      className="co-discount-input"
                      type="number"
                      min={0}
                      max={maxRedeemable}
                      value={pointsInput}
                      onChange={(e) => setPointsInput(e.target.value)}
                      placeholder={`Points to redeem (max ${maxRedeemable})`}
                      aria-label="Points to redeem"
                    />
                    <button className="co-discount-btn" onClick={handleRedeemMax}>Max</button>
                  </div>
                  {pointsRedeeming > 0 && (
                    <div className="co-discount-success">
                      <span>Redeeming {pointsRedeeming} points = -{fmt(pointsValue)}</span>
                      <button onClick={() => setPointsInput("")} style={{ background: "none", border: "none", color: "inherit", cursor: "pointer", fontSize: 16 }}>&#10005;</button>
                    </div>
                  )}
                </>
              ) : (
                <p style={{ fontSize: 13, margin: 0, opacity: 0.6 }}>
                  {userCtx.user
                    ? "Earn points on this order — you'll be able to redeem them at your next checkout."
                    : "Sign up to earn and redeem loyalty points."}
                </p>
              )}
            </div>

            <div className="co-card">
              <h3 className="co-section-title">Gift Options</h3>
              <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 14, cursor: "pointer" }}>
                <input type="checkbox" checked={giftWrap} onChange={(e) => setGiftWrap(e.target.checked)} />
                <span>Gift wrap this order (+{fmt(GIFT_WRAP_FEE)})</span>
              </label>
              {giftWrap && (
                <div style={{ marginTop: 12 }}>
                  <textarea
                    value={giftMessage}
                    onChange={(e) => setGiftMessage(e.target.value.slice(0, 500))}
                    placeholder="Gift message (printed on the packing slip, prices hidden on the invoice)..."
                    maxLength={500}
                    rows={3}
                    style={{ width: "100%", padding: "10px 14px", fontSize: 14, background: "var(--bg, rgba(255,255,255,0.06))", border: "1px solid var(--border, rgba(255,255,255,0.15))", borderRadius: 8, color: "var(--text, #e0e0e0)", fontFamily: "inherit", resize: "vertical" }}
                  />
                  <p style={{ fontSize: 12, opacity: 0.5, margin: "4px 0 0", textAlign: "right" }}>{giftMessage.length}/500</p>
                </div>
              )}
            </div>

            {stepUpRequired && (
              <div className="co-card">
                <h3 className="co-section-title">Security Verification</h3>
                <p style={{ fontSize: 13, margin: "0 0 8px", opacity: 0.7 }}>
                  This order requires two-factor confirmation. Enter the code from your authenticator app.
                </p>
                <input
                  className="co-discount-input"
                  value={mfaCode}
                  onChange={(e) => setMfaCode(e.target.value.trim())}
                  placeholder="6-digit code"
                  inputMode="numeric"
                  aria-label="Two-factor code"
                />
              </div>
            )}

            <div className="co-card">
              <div className="co-summary-row">
                <span>Subtotal</span>
                <span>{fmt(subtotal)}</span>
              </div>
              {giftWrap && (
                <div className="co-summary-row">
                  <span>Gift wrap</span>
                  <span>+{fmt(GIFT_WRAP_FEE)}</span>
                </div>
              )}
              {appliedCode && (
                <div className="co-summary-row" style={{ color: "var(--neon-green)" }}>
                  <span>Discount ({discountLabel})</span>
                  <span>-{fmt(discountAmount)}</span>
                </div>
              )}
              {pointsRedeeming > 0 && (
                <div className="co-summary-row" style={{ color: "var(--neon-green)" }}>
                  <span>Loyalty points ({pointsRedeeming})</span>
                  <span>-{fmt(pointsValue)}</span>
                </div>
              )}
              <div className="co-summary-total">
                <span>Total</span>
                <span>{fmt(finalTotal)}</span>
              </div>
              <p className="co-points-note">
                {userCtx.user
                  ? `You'll earn ~${Math.max(0, Math.round(finalTotal))} rewards points`
                  : "Sign up to earn rewards points on this order"}
              </p>
            </div>

            {!orderId && (
              <button
                className="co-apply-btn"
                onClick={handleCheckout}
                disabled={placing}
              >
                {placing ? "Placing order..." : userCtx.user ? "Place Order" : "Place Order as Guest"}
              </button>
            )}
          </div>
        )}
      </div>
    </>
  );
}
