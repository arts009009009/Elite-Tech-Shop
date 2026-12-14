"use client";
import { useCallback, useRef, useState } from "react";

// Frostbite OS "Share Card": renders a theme-branded snapshot card of the
// user's Frostbite desktop stats (theme colors, running apps, FrostCraft
// build high score) onto a canvas and downloads it as a PNG.
//
// Theme colors are read from the live CSS custom properties so the card
// always matches the active theme profile.

type Stats = {
  blocksPlaced: number;
  highScore: number;
};

function readCssVar(name: string, fallback: string): string {
  try {
    const raw = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
    return raw || fallback;
  } catch {
    return fallback;
  }
}

function drawCard(accent: string, bg: string, text: string, stats: Stats): HTMLCanvasElement {
  const W = 800;
  const H = 420;
  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d");
  if (!ctx) return canvas;

  // Backdrop
  const grad = ctx.createLinearGradient(0, 0, W, H);
  grad.addColorStop(0, bg);
  grad.addColorStop(1, "#050510");
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, W, H);

  // Accent frame
  ctx.strokeStyle = accent;
  ctx.lineWidth = 3;
  ctx.strokeRect(14, 14, W - 28, H - 28);

  // Title
  ctx.fillStyle = accent;
  ctx.font = "bold 40px 'Segoe UI', system-ui, sans-serif";
  ctx.fillText("Frostbite OS", 48, 92);
  ctx.fillStyle = text;
  ctx.font = "16px 'Segoe UI', system-ui, sans-serif";
  ctx.fillText("Elite Tech Shop — mini desktop", 48, 122);

  // Stats
  const rows: [string, string][] = [
    ["FrostCraft best build", `${stats.highScore} blocks`],
    ["Blocks placed (session)", `${stats.blocksPlaced}`],
  ];
  let y = 190;
  for (const [label, value] of rows) {
    ctx.fillStyle = text;
    ctx.font = "600 20px 'Segoe UI', system-ui, sans-serif";
    ctx.fillText(`${label}:`, 48, y);
    ctx.fillStyle = accent;
    ctx.font = "20px 'Segoe UI', system-ui, sans-serif";
    ctx.fillText(value, 320, y);
    y += 44;
  }

  // Footer
  ctx.fillStyle = text;
  ctx.globalAlpha = 0.55;
  ctx.font = "14px 'Segoe UI', system-ui, sans-serif";
  ctx.fillText("Crafted in Frostbite OS · elite-tech.shop", 48, H - 48);
  ctx.globalAlpha = 1;

  return canvas;
}

export default function ShareCard() {
  const [busy, setBusy] = useState(false);
  const previewRef = useRef<HTMLCanvasElement | null>(null);

  const generate = useCallback(() => {
    setBusy(true);
    try {
      const stats: Stats = {
        blocksPlaced: Number(localStorage.getItem("frostcraft_session_builds")) || 0,
        highScore: Number(localStorage.getItem("frostcraft_best_builds")) || 0,
      };
      const card = drawCard(
        readCssVar("--accent", "#00d4ff"),
        readCssVar("--bg", "#0a0a0f"),
        readCssVar("--text", "#e0e0e0"),
        stats,
      );
      previewRef.current = card;
      // Open the PNG in a new tab for saving/sharing.
      card.toBlob((blob) => {
        if (!blob) return;
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = "frostbite-os-card.png";
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 5000);
      }, "image/png");
    } finally {
      setBusy(false);
    }
  }, []);

  return (
    <div style={{ padding: 20, height: "100%", overflow: "auto" }}>
      <h2 style={{ margin: "0 0 8px", fontSize: 20, color: "var(--text-h, var(--text, #e0e0e0))" }}>Share Card</h2>
      <p style={{ fontSize: 13, opacity: 0.7, margin: "0 0 16px" }}>
        Export a theme-branded snapshot of your Frostbite OS stats as a PNG — ready for Discord, forums or anywhere else.
      </p>
      <button
        onClick={generate}
        disabled={busy}
        style={{
          padding: "12px 24px",
          background: "var(--accent, #00d4ff)",
          color: "#fff",
          border: "none",
          borderRadius: 8,
          fontWeight: 700,
          cursor: busy ? "wait" : "pointer",
        }}
      >
        {busy ? "Generating..." : "Generate & Download"}
      </button>
    </div>
  );
}
