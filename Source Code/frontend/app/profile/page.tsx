"use client";
import { useState, useEffect, useCallback } from "react";
import Navbar from "@/components/Navbar";
import { useUser } from "@/context/UserContext";
import { useCart } from "@/context/CartContext";
import { goFetch } from "@/lib/goFetch";

type Profile = { display_name: string; avatar: string; bio: string; theme: string };
type Subscription = { id: string; product_id: number; quantity: number; cadence_days: number; next_run_at: string; active: boolean };

// Gift wrapping fee and referral bonus copy kept in sync with the Go backend.
const REFERRAL_BONUS_POINTS = 500;

export default function ProfilePage() {
  const { user, isAuthenticated, updateProfile, saveCurrentCart, loadSavedCart } = useUser();
  const { cart } = useCart();
  const [displayName, setDisplayName] = useState("");
  const [bio, setBio] = useState("");
  const [avatar, setAvatar] = useState("");
  const [message, setMessage] = useState("");
  const [oldPassword, setOldPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [pwMessage, setPwMessage] = useState("");
  const [savedCartMsg, setSavedCartMsg] = useState("");
  const [subscriptions, setSubscriptions] = useState<Subscription[]>([]);
  const [referralCode, setReferralCode] = useState("");
  const [referredBy, setReferredBy] = useState<string | null>(null);

  const loadSubscriptions = useCallback(() => {
    goFetch("/api/subscriptions").then(r => (r.ok ? r.json() : []))
      .then((data: Subscription[]) => setSubscriptions(Array.isArray(data) ? data.filter(s => s.active) : []))
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (!user) return;
    goFetch("/api/profile").then(r => r.json()).then((data: Profile) => {
      setDisplayName(data.display_name || user.username);
      setBio(data.bio || "");
      setAvatar(data.avatar || "");
    }).catch(() => {});
    loadSubscriptions();
    goFetch("/api/referrals").then(r => (r.ok ? r.json() : null)).then((data: { referral_code?: string; referred_by?: string } | null) => {
      if (data) {
        setReferralCode(data.referral_code || "");
        setReferredBy(data.referred_by || null);
      }
    }).catch(() => {});
  }, [user, loadSubscriptions]);

  const handleCancelSubscription = async (id: string) => {
    try {
      const res = await goFetch(`/api/subscriptions/${encodeURIComponent(id)}`, { method: "DELETE" });
      if (res.ok) {
        setSubscriptions(prev => prev.filter(s => s.id !== id));
        window.dispatchEvent(new CustomEvent("notify", { detail: "Subscription cancelled." }));
      }
    } catch {}
  };

  const handleSaveProfile = async () => {
    try {
      const res = await goFetch("/api/profile", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ display_name: displayName, bio, avatar, theme: "" }),
      });
      if (res.ok) {
        updateProfile({ displayName, bio, avatar });
        setMessage("Profile updated!");
        setTimeout(() => setMessage(""), 3000);
      } else {
        const data = await res.json().catch(() => ({}));
        setMessage((data as { error?: string }).error || "Failed to update profile");
      }
    } catch { setMessage("Failed to update profile"); }
  };

  const handleChangePassword = async () => {
    setPwMessage("");
    if (newPassword.length < 8) { setPwMessage("Password must be at least 8 characters"); return; }
    try {
      const res = await goFetch("/api/profile/password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ old_password: oldPassword, new_password: newPassword }),
      });
      const data = await res.json();
      if (res.ok) { setPwMessage("Password changed!"); setOldPassword(""); setNewPassword(""); }
      else { setPwMessage(data.error || "Failed"); }
    } catch { setPwMessage("Failed to change password"); }
  };

  const handleSaveCart = () => {
    if (!user) return;
    const cartData = cart.map(item => ({ id: item.id, title: item.title, price: item.price, currency: item.currency, quantity: item.quantity }));
    saveCurrentCart(user.username, cartData);
    setSavedCartMsg("Cart saved locally!");
    setTimeout(() => setSavedCartMsg(""), 3000);
  };

  const handleLoadCart = () => {
    if (!user) return;
    const saved = loadSavedCart(user.username);
    if (saved) { setSavedCartMsg("Loaded " + saved.length + " saved items"); }
    else { setSavedCartMsg("No saved cart found"); }
    setTimeout(() => setSavedCartMsg(""), 3000);
  };

  if (!isAuthenticated) {
    return (
      <>
        <Navbar />
        <div className="container py-10 text-center">
          <h1>Profile</h1>
          <p className="text-[#888] mt-4">Please log in to view your profile.</p>
        </div>
      </>
    );
  }

  return (
    <>
      <Navbar />
      <div className="container max-w-[640px] mx-auto py-6">
        <h1 className="text-2xl font-bold mb-6">Your Profile</h1>

        <div className="mb-4 p-6 rounded-lg" style={{ background: "var(--card-bg, #111)", border: "1px solid var(--border, #333)" }}>
          <h2 className="text-lg mb-4">Profile Settings</h2>
          <label className="block text-xs text-[#888] mb-1">Display Name</label>
          <input className="input w-full" value={displayName} onChange={(e) => setDisplayName(e.target.value)} placeholder="Your display name" />
          <label className="block text-xs text-[#888] mt-3 mb-1">Bio</label>
          <textarea className="input w-full min-h-[80px] resize-y" value={bio} onChange={(e) => setBio(e.target.value)} placeholder="Tell us about yourself" />
          <label className="block text-xs text-[#888] mt-3 mb-1">Avatar URL</label>
          <input className="input w-full" value={avatar} onChange={(e) => setAvatar(e.target.value)} placeholder="https://example.com/avatar.png" />
          <button onClick={handleSaveProfile} className="mt-4 px-4 py-2 bg-[var(--accent,#00d4ff)] text-white border-none rounded cursor-pointer text-sm">Save Profile</button>
          {message && <p className="text-[13px] mt-2 text-[#39FF14]">{message}</p>}
        </div>

        <div className="mb-4 p-6 rounded-lg" style={{ background: "var(--card-bg, #111)", border: "1px solid var(--border, #333)" }}>
          <h2 className="text-lg mb-4">Change Password</h2>
          <label className="block text-xs text-[#888] mb-1">Current Password</label>
          <input className="input w-full" type="password" value={oldPassword} onChange={(e) => setOldPassword(e.target.value)} />
          <label className="block text-xs text-[#888] mt-3 mb-1">New Password (min 8 chars)</label>
          <input className="input w-full" type="password" value={newPassword} onChange={(e) => setNewPassword(e.target.value)} />
          <button onClick={handleChangePassword} className="mt-4 px-4 py-2 bg-[var(--accent,#00d4ff)] text-white border-none rounded cursor-pointer text-sm">Change Password</button>
          {pwMessage && <p className="text-[13px] mt-2" style={{ color: pwMessage.includes("changed") ? "#39FF14" : "#ff4040" }}>{pwMessage}</p>}
        </div>

        <div className="mb-4 p-6 rounded-lg" style={{ background: "var(--card-bg, #111)", border: "1px solid var(--border, #333)" }}>
          <h2 className="text-lg mb-4">Subscriptions</h2>
          <p className="text-[13px] text-[#888] mb-4">Auto-replenish orders you set up from product pages.</p>
          {subscriptions.length === 0 ? (
            <p className="text-[13px] text-[#888]">No active subscriptions.</p>
          ) : (
            <div className="flex flex-col gap-2">
              {subscriptions.map((sub) => (
                <div key={sub.id} className="flex items-center justify-between text-[13px] border-b pb-2" style={{ borderColor: "var(--border, #333)" }}>
                  <span>Product #{sub.product_id} · every {sub.cadence_days} days · next {new Date(sub.next_run_at).toLocaleDateString()}</span>
                  <button onClick={() => handleCancelSubscription(sub.id)} className="px-2 py-1 text-xs rounded cursor-pointer" style={{ border: "1px solid #ff4040", color: "#ff4040", background: "transparent" }}>Cancel</button>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="mb-4 p-6 rounded-lg" style={{ background: "var(--card-bg, #111)", border: "1px solid var(--border, #333)" }}>
          <h2 className="text-lg mb-4">Refer &amp; Earn</h2>
          {referredBy && (
            <p className="text-[13px] text-[#888] mb-2">You were referred by <strong>{referredBy}</strong>.</p>
          )}
          {referralCode ? (
            <>
              <p className="text-[13px] text-[#888] mb-2">Share your code — you and your friend each get {REFERRAL_BONUS_POINTS} bonus points when they sign up.</p>
              <code className="text-base font-bold px-3 py-1 rounded" style={{ background: "rgba(0,212,255,0.1)", color: "var(--accent, #00d4ff)", letterSpacing: 2 }}>{referralCode}</code>
            </>
          ) : (
            <p className="text-[13px] text-[#888]">Sign-up referrals are issued automatically with your account.</p>
          )}
        </div>

        <div className="p-6 rounded-lg" style={{ background: "var(--card-bg, #111)", border: "1px solid var(--border, #333)" }}>
          <h2 className="text-lg mb-4">Saved Carts</h2>
          <p className="text-[13px] text-[#888] mb-4">Save your current cart and restore it later.</p>
          <div className="flex gap-2">
            <button onClick={handleSaveCart} className="px-4 py-2 text-white border-none rounded cursor-pointer text-sm" style={{ background: "#ecc94b", color: "#000" }}>Save Cart</button>
            <button onClick={handleLoadCart} className="px-4 py-2 text-white border-none rounded cursor-pointer text-sm bg-[#48bb78]">Load Saved Cart</button>
          </div>
          {savedCartMsg && <p className="text-[13px] mt-2 text-[#39FF14]">{savedCartMsg}</p>}
        </div>
      </div>
    </>
  );
}
