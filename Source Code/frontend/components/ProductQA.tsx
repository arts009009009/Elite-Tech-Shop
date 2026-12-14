"use client";
import { useCallback, useEffect, useState } from "react";
import { goFetch } from "@/lib/goFetch";

type Question = {
  id: number;
  product_id: number;
  username: string;
  question: string;
  answer?: string;
  answered_by?: string;
  created_at: string;
};

// Strip control characters and cap length before display/submission; the
// backend re-validates, this keeps the client honest.
function sanitize(text: string, maxLen: number): string {
  return text.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, maxLen);
}

export default function ProductQA({ productId }: { productId: number }) {
  const [questions, setQuestions] = useState<Question[]>([]);
  const [loading, setLoading] = useState(true);
  const [newQuestion, setNewQuestion] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [isAdmin, setIsAdmin] = useState(false);
  const [answerDrafts, setAnswerDrafts] = useState<Record<number, string>>({});

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      setLoading(true);
      try {
        const res = await goFetch(`/api/questions?product_id=${productId}`);
        const data = res.ok ? await res.json() : [];
        if (!cancelled) setQuestions(Array.isArray(data) ? data : []);
      } catch {
        if (!cancelled) setQuestions([]);
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    load();
    return () => { cancelled = true; };
  }, [productId]);

  useEffect(() => {
    let cancelled = false;
    goFetch("/api/auth/me")
      .then((r) => (r.ok ? r.json() : null))
      .then((data: { role?: string } | null) => {
        if (!cancelled && data?.role === "admin") setIsAdmin(true);
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, []);

  const handleAsk = useCallback(async () => {
    const text = sanitize(newQuestion, 500);
    if (!text || submitting) return;
    setSubmitting(true);
    try {
      const res = await goFetch("/api/questions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ product_id: productId, question: text }),
      });
      if (res.status === 201) {
        const q = await res.json();
        setQuestions((prev) => [...prev, q]);
        setNewQuestion("");
        window.dispatchEvent(new CustomEvent("notify", { detail: "Question submitted!" }));
      } else if (res.status === 401) {
        window.dispatchEvent(new CustomEvent("notify", { detail: "Please login to ask a question." }));
      } else {
        window.dispatchEvent(new CustomEvent("notify", { detail: "Could not submit question." }));
      }
    } catch {
      window.dispatchEvent(new CustomEvent("notify", { detail: "Could not submit question." }));
    } finally {
      setSubmitting(false);
    }
  }, [newQuestion, productId, submitting]);

  const handleAnswer = useCallback(async (questionId: number) => {
    const text = sanitize(answerDrafts[questionId] ?? "", 500);
    if (!text) return;
    try {
      const res = await goFetch(`/api/questions/${questionId}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ answer: text }),
      });
      if (res.ok) {
        const updated = await res.json();
        setQuestions((prev) => prev.map((q) => (q.id === questionId ? updated : q)));
        setAnswerDrafts((prev) => ({ ...prev, [questionId]: "" }));
        window.dispatchEvent(new CustomEvent("notify", { detail: "Answer posted." }));
      } else {
        window.dispatchEvent(new CustomEvent("notify", { detail: "Could not post answer." }));
      }
    } catch {
      window.dispatchEvent(new CustomEvent("notify", { detail: "Could not post answer." }));
    }
  }, [answerDrafts]);

  return (
    <div>
      {loading ? (
        <p className="pd-review-empty">Loading questions...</p>
      ) : questions.length === 0 ? (
        <p className="pd-review-empty">No questions yet. Be the first to ask!</p>
      ) : (
        questions.map((q) => (
          <div key={q.id} className="pd-review-card">
            <p>
              <strong>Q: {q.question}</strong>
            </p>
            <p style={{ opacity: 0.5, fontSize: 12, margin: "4px 0 0" }}>— {q.username}</p>
            {q.answer ? (
              <p style={{ marginTop: 8, color: "var(--accent, #00d4ff)" }}>
                <strong>A: {q.answer}</strong>
                {q.answered_by && <span style={{ opacity: 0.6, fontSize: 12 }}> — {q.answered_by}</span>}
              </p>
            ) : isAdmin && (
              <div className="pd-review-row">
                <input
                  className="pd-review-input"
                  value={answerDrafts[q.id] ?? ""}
                  onChange={(e) => setAnswerDrafts((prev) => ({ ...prev, [q.id]: e.target.value }))}
                  onKeyDown={(e) => { if (e.key === "Enter") handleAnswer(q.id); }}
                  placeholder="Write an answer..."
                />
                <button className="pd-review-submit" onClick={() => handleAnswer(q.id)}>Answer</button>
              </div>
            )}
          </div>
        ))
      )}
      <div className="pd-review-row">
        <input
          className="pd-review-input"
          value={newQuestion}
          onChange={(e) => setNewQuestion(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter") handleAsk(); }}
          placeholder="Ask a question about this product..."
          maxLength={500}
        />
        <button className="pd-review-submit" onClick={handleAsk} disabled={submitting}>
          {submitting ? "..." : "Ask"}
        </button>
      </div>
    </div>
  );
}
