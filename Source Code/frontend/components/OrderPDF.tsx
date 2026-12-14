"use client";

import { memo } from "react";
import { useLanguage } from "@/context/LanguageContext";

interface OrderItem {
  title: string;
  price: number;
  quantity: number;
  currency: string;
}

interface Order {
  id: string;
  items: OrderItem[];
  total: number;
  currency: string;
  date: string;
  user: string;
  giftWrap?: boolean;
  giftMessage?: string;
}

type Lang = "en" | "ar" | "ru" | "fr" | "es" | "de" | "zh" | "ja" | "pt" | "hi";

// Gift label (English only: the gift copy of the invoice is a packing slip
// for the recipient, who may not read the shopper's language).
const GIFT_LABELS = {
  giftFor: "A GIFT FOR YOU",
  giftNote: "A note from your gift-giver:",
  pricesHidden: "Prices have been hidden on this gift copy.",
};

// Invoice vocabulary for all 10 supported shop languages. Arabic renders RTL.
const INVOICE_LABELS: Record<Lang, {
  invoice: string; order: string; date: string; customer: string;
  item: string; qty: string; price: string; subtotal: string; total: string;
  thanks: string; accentName: string;
}> = {
  en: { invoice: "INVOICE", order: "Order", date: "Date", customer: "Customer", item: "Item", qty: "Qty", price: "Price", subtotal: "Subtotal", total: "Total", thanks: "Thank you for your purchase!", accentName: "Elite Tech Shop" },
  ar: { invoice: "فاتورة", order: "الطلب", date: "التاريخ", customer: "العميل", item: "المنتج", qty: "الكمية", price: "السعر", subtotal: "المجموع الجزئي", total: "الإجمالي", thanks: "شكرًا لشرائك!", accentName: "إيليت تك شوب" },
  ru: { invoice: "СЧЁТ", order: "Заказ", date: "Дата", customer: "Клиент", item: "Товар", qty: "Кол-во", price: "Цена", subtotal: "Подытог", total: "Итого", thanks: "Спасибо за покупку!", accentName: "Elite Tech Shop" },
  fr: { invoice: "FACTURE", order: "Commande", date: "Date", customer: "Client", item: "Article", qty: "Qté", price: "Prix", subtotal: "Sous-total", total: "Total", thanks: "Merci de votre achat !", accentName: "Elite Tech Shop" },
  es: { invoice: "FACTURA", order: "Pedido", date: "Fecha", customer: "Cliente", item: "Artículo", qty: "Cant.", price: "Precio", subtotal: "Subtotal", total: "Total", thanks: "¡Gracias por tu compra!", accentName: "Elite Tech Shop" },
  de: { invoice: "RECHNUNG", order: "Bestellung", date: "Datum", customer: "Kunde", item: "Artikel", qty: "Menge", price: "Preis", subtotal: "Zwischensumme", total: "Gesamt", thanks: "Vielen Dank für Ihren Einkauf!", accentName: "Elite Tech Shop" },
  zh: { invoice: "发票", order: "订单", date: "日期", customer: "客户", item: "商品", qty: "数量", price: "单价", subtotal: "小计", total: "总计", thanks: "感谢您的购买！", accentName: "Elite Tech Shop" },
  ja: { invoice: "請求書", order: "注文", date: "日付", customer: "お客様", item: "商品", qty: "数量", price: "価格", subtotal: "小計", total: "合計", thanks: "ご購入ありがとうございます！", accentName: "Elite Tech Shop" },
  pt: { invoice: "FATURA", order: "Pedido", date: "Data", customer: "Cliente", item: "Item", qty: "Qtd.", price: "Preço", subtotal: "Subtotal", total: "Total", thanks: "Obrigado pela sua compra!", accentName: "Elite Tech Shop" },
  hi: { invoice: "इनवॉइस", order: "ऑर्डर", date: "दिनांक", customer: "ग्राहक", item: "आइटम", qty: "मात्रा", price: "मूल्य", subtotal: "उप-योग", total: "कुल", thanks: "आपकी खरीद के लिए धन्यवाद!", accentName: "Elite Tech Shop" },
};

const RTL_LANGS = new Set<Lang>(["ar"]);

// Escape dynamic values before interpolating them into the generated HTML —
// product titles / customer names are user-controlled (stored XSS otherwise).
function escapeHtml(value: string): string {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

// Reads a CSS custom property from the live theme so the invoice matches the
// shopper's current theme (accent color) at print time.
function readThemeAccent(): string {
  try {
    const raw = getComputedStyle(document.documentElement).getPropertyValue("--accent").trim();
    if (/^#[0-9a-fA-F]{3,8}$/.test(raw) || raw.startsWith("rgb")) return raw;
  } catch {}
  return "#00d4ff";
}

function generateInvoiceHTML(order: Order, lang: Lang, accent: string): string {
  const labels = INVOICE_LABELS[lang] ?? INVOICE_LABELS.en;
  const rtl = RTL_LANGS.has(lang);
  const dir = rtl ? "rtl" : "ltr";
  const textAlign = rtl ? "right" : "left";
  const alignEnd = rtl ? "left" : "right";

  const orderShort = escapeHtml(order.id.slice(-8));
  const isGift = !!order.giftWrap;
  const itemsHTML = order.items
    .map((item) => {
      const subtotal = (item.price * item.quantity).toFixed(2);
      const priceCells = isGift
        ? ""
        : `
          <td style="padding:10px 12px;border-bottom:1px solid #eee;text-align:${alignEnd};">${item.price.toFixed(2)} ${escapeHtml(item.currency)}</td>
          <td style="padding:10px 12px;border-bottom:1px solid #eee;text-align:${alignEnd};">${subtotal} ${escapeHtml(item.currency)}</td>`;
      return `
        <tr>
          <td style="padding:10px 12px;border-bottom:1px solid #eee;text-align:${textAlign};">${escapeHtml(item.title)}</td>
          <td style="padding:10px 12px;border-bottom:1px solid #eee;text-align:center;">${item.quantity}</td>${priceCells}
        </tr>`;
    })
    .join("");

  return `<!DOCTYPE html>
<html lang="${lang}" dir="${dir}">
<head>
  <meta charset="UTF-8" />
  <title>${labels.invoice} #${orderShort}</title>
  <style>
    @media print {
      body { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    }
  </style>
</head>
<body style="margin:0;padding:0;background:#fff;font-family:'Segoe UI',Tahoma,Geneva,Verdana,sans-serif;color:#222;" dir="${dir}">
  <div style="max-width:700px;margin:40px auto;padding:32px 40px;background:#fff;border:1px solid #e0e0e0;border-radius:4px;">

    <div style="display:flex;justify-content:space-between;align-items:flex-start;margin-bottom:32px;">
      <div>
        <h1 style="margin:0;font-size:24px;font-weight:700;color:${accent};">${escapeHtml(labels.accentName)}</h1>
      </div>
      <div style="text-align:${alignEnd};">
        ${isGift
          ? `<h2 style="margin:0;font-size:26px;font-weight:700;color:${accent};letter-spacing:3px;">${escapeHtml(GIFT_LABELS.giftFor)}</h2>`
          : `<h2 style="margin:0;font-size:28px;font-weight:700;color:#333;letter-spacing:2px;">${escapeHtml(labels.invoice)}</h2>`}
      </div>
    </div>

    <div style="display:flex;justify-content:space-between;margin-bottom:28px;padding-bottom:16px;border-bottom:2px solid ${accent};">
      <div style="text-align:${textAlign};">
        <p style="margin:0 0 4px 0;font-size:13px;color:#888;text-transform:uppercase;letter-spacing:1px;">${escapeHtml(labels.order)}</p>
        <p style="margin:0 0 12px 0;font-size:16px;font-weight:600;color:#333;">#${orderShort}</p>
        <p style="margin:0 0 4px 0;font-size:13px;color:#888;text-transform:uppercase;letter-spacing:1px;">${escapeHtml(labels.date)}</p>
        <p style="margin:0;font-size:15px;color:#444;">${escapeHtml(order.date)}</p>
      </div>
      <div style="text-align:${alignEnd};">
        <p style="margin:0 0 4px 0;font-size:13px;color:#888;text-transform:uppercase;letter-spacing:1px;">${escapeHtml(labels.customer)}</p>
        <p style="margin:0;font-size:15px;color:#444;">${escapeHtml(order.user)}</p>
      </div>
    </div>

    <table style="width:100%;border-collapse:collapse;margin-bottom:24px;">
      <thead>
        <tr style="background:#f7f7f9;">
          <th style="padding:10px 12px;text-align:${textAlign};font-size:13px;text-transform:uppercase;letter-spacing:1px;color:#888;border-bottom:2px solid #ddd;">${escapeHtml(labels.item)}</th>
          <th style="padding:10px 12px;text-align:center;font-size:13px;text-transform:uppercase;letter-spacing:1px;color:#888;border-bottom:2px solid #ddd;">${escapeHtml(labels.qty)}</th>
          ${isGift ? "" : `
          <th style="padding:10px 12px;text-align:${alignEnd};font-size:13px;text-transform:uppercase;letter-spacing:1px;color:#888;border-bottom:2px solid #ddd;">${escapeHtml(labels.price)}</th>
          <th style="padding:10px 12px;text-align:${alignEnd};font-size:13px;text-transform:uppercase;letter-spacing:1px;color:#888;border-bottom:2px solid #ddd;">${escapeHtml(labels.subtotal)}</th>`}
        </tr>
      </thead>
      <tbody>
        ${itemsHTML}
      </tbody>
      ${isGift ? "" : `
      <tfoot>
        <tr>
          <td colspan="3" style="padding:14px 12px;text-align:${alignEnd};font-size:16px;font-weight:700;color:#333;border-top:2px solid #333;">${escapeHtml(labels.total)}</td>
          <td style="padding:14px 12px;text-align:${alignEnd};font-size:16px;font-weight:700;color:${accent};border-top:2px solid #333;">${order.total.toFixed(2)} ${escapeHtml(order.currency)}</td>
        </tr>
      </tfoot>`}
    </table>

    ${isGift ? `
    <div style="margin-top:8px;padding:16px;background:#f7f7f9;border:1px solid #e0e0e0;border-radius:4px;">
      ${order.giftMessage ? `
      <p style="margin:0 0 8px 0;font-size:13px;color:#888;text-transform:uppercase;letter-spacing:1px;">${escapeHtml(GIFT_LABELS.giftNote)}</p>
      <p style="margin:0;font-size:15px;color:#333;white-space:pre-wrap;">${escapeHtml(order.giftMessage)}</p>` : ""}
      <p style="margin:${order.giftMessage ? "12px" : "0"} 0 0 0;font-size:13px;color:#888;font-style:italic;">${escapeHtml(GIFT_LABELS.pricesHidden)}</p>
    </div>` : ""}

    <div style="margin-top:32px;padding-top:20px;border-top:1px solid #eee;text-align:center;">
      <p style="margin:0;font-size:15px;color:#888;">${escapeHtml(isGift ? GIFT_LABELS.giftFor : labels.thanks)}</p>
    </div>
  </div>

  <script>window.onload = function() { window.print(); }<\\/script>
</body>
</html>`;
}

function OrderPDF({ order }: { order: Order }) {
  const { language } = useLanguage();

  const handlePrint = () => {
    const lang = (INVOICE_LABELS[language as Lang] ? language : "en") as Lang;
    const html = generateInvoiceHTML(order, lang, readThemeAccent());
    const printWindow = window.open("", "_blank", "width=800,height=600");
    if (printWindow) {
      printWindow.document.write(html);
      printWindow.document.close();
    }
  };

  return (
    <button
      onClick={handlePrint}
      style={{
        background: "transparent",
        color: "var(--accent, #00d4ff)",
        border: "1px solid var(--accent, #00d4ff)",
        borderRadius: "6px",
        padding: "10px 20px",
        fontSize: "14px",
        fontWeight: 600,
        cursor: "pointer",
        letterSpacing: "0.5px",
        transition: "all 0.2s ease",
        boxShadow: "0 0 8px rgba(0,212,255,0.15)",
      }}
      onMouseEnter={(e) => {
        const el = e.currentTarget;
        el.style.background = "rgba(0,212,255,0.1)";
        el.style.boxShadow = "0 0 16px rgba(0,212,255,0.3)";
      }}
      onMouseLeave={(e) => {
        const el = e.currentTarget;
        el.style.background = "transparent";
        el.style.boxShadow = "0 0 8px rgba(0,212,255,0.15)";
      }}
    >
      Download Invoice
    </button>
  );
}

export default memo(OrderPDF);
