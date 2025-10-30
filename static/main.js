
  // main.js - كامل
// ملاحظات:
// - يحتوي على console.log مكثّف لتتبع المشكلة
// - يعرض debug info واضحًا في الأعلى (results.prepend)
// - يوجد خيار لفرض debug مؤقتًا (معلّق)

//alert("main.js loaded");
console.log("main.js loaded");
window.addEventListener("error", (e) => {
  console.error("Global JS error:", e.message, "at", e.filename, ":", e.lineno);
});



// انتبه لتحميل DOM قبل الربط
document.addEventListener("DOMContentLoaded", () => {
  const analyzeBtn = document.getElementById("analyze-btn");
  if (!analyzeBtn) {
    console.error("لم أجد العنصر analyze-btn في الصفحة.");
    return;
  }
  analyzeBtn.addEventListener("click", analyze);

  // جلب api key مخزن إن وُجد
  try {
    const stored = localStorage.getItem("td_api_key");
    if (stored) {
      const input = document.getElementById("api-key");
      if (input) input.value = stored;
    }
  } catch (e) {
    console.warn("لم أتمكن من الوصول إلى localStorage:", e);
  }
});
console.log("main.js loaded");

async function analyze() {
  console.log("analyze() called");
  const apiKeyElem = document.getElementById("api-key");
  const symbolElem = document.getElementById("symbol");
  const intervalElem = document.getElementById("interval");
  const horizonElem = document.getElementById("horizon");
  const candleModeElem = document.getElementById("candle-mode");
  const results = document.getElementById("results");
  const status = document.getElementById("status");
  const topBadge = document.getElementById("top-accuracy-badge");

  if (!results || !status) {
    console.error("العناصر الأساسية results أو status غير موجودة في الـ HTML.");
    return;
  }

  const apiKey = (apiKeyElem?.value || "").trim();
  const symbol = (symbolElem?.value || "EUR/USD").trim();
  const interval = (intervalElem?.value || "1min").trim();
  const horizon = parseInt(horizonElem?.value || "3", 10) || 3;
  const candleMode = (candleModeElem?.value || "last_closed");
  const useCurrentCandle = (candleMode === "current");

  // بنيّة المؤشرات
  const indicators = [];
  if (document.getElementById("ind-macd")?.checked) indicators.push("MACD");
  if (document.getElementById("ind-bb")?.checked) indicators.push("Bollinger Bands");
  if (document.getElementById("ind-ema50")?.checked) indicators.push("EMA50");
  if (document.getElementById("ind-rsi")?.checked) indicators.push("RSI");
  if (document.getElementById("ind-volume")?.checked) indicators.push("Volume");

  // واجهة
  results.innerHTML = "";
  try { topBadge.classList.add("d-none"); } catch {}
  console.log("Sending request:", { symbol, interval, horizon, indicators, useCurrentCandle });
  status.textContent = "جاري التحليل...";

  // فحص بسيط
  if (!apiKey) {
    status.textContent = "أدخل مفتاح API في الأعلى أو خزّنه.";
    console.warn("لا يوجد API key.");
    return;
  }

  // طلب السيرفر
  const payload = {
    api_key: apiKey,
    symbol,
    interval,
    horizon,
    indicators,
    use_current_candle: useCurrentCandle,
    outputsize: 400
  };
  console.log("إرسال طلب /analyze مع:", payload);

  try {
    const resp = await fetch("/analyze", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    });

    // رصد حالة الشبكة
    console.log("Response status:", resp.status, resp.statusText);

    let data;
    try {
      data = await resp.json();
      console.log("Response status:", resp.status);
console.log("Response data:", data);
    } catch (errJson) {
      console.error("فشل تحويل JSON من الاستجابة:", errJson);
      status.textContent = "فشل قراءة استجابة السيرفر (غير JSON). تفقد الـ Console.";
      return;
    }
    console.log("Data from /analyze:", data);

    if (!resp.ok) {
      const errMsg = data && data.error ? data.error : `خطأ من السيرفر: ${resp.status}`;
      console.error("خطأ في استجابة /analyze:", errMsg);
      status.textContent = errMsg;
      return;
    }

    // عرض أعلى دقة لو موجود
    if (data.top_accuracy && typeof data.top_accuracy.accuracy === "number") {
      try {
        topBadge.textContent = `أعلى دقة: ${data.top_accuracy.indicator} = ${data.top_accuracy.accuracy}%`;
        topBadge.classList.remove("d-none");
      } catch {}
    }

    // بناء البطاقة الأساسية
    const card = document.createElement("div");
    card.className = "col-12";
    card.innerHTML = `
      <div class="card">
        <div class="card-body">
          <div class="d-flex justify-content-between flex-wrap gap-2">
            <div class="col-md-3"><strong>زوج العملات:</strong> ${escapeHtml(data.symbol || symbol)}</div>
            <div class="col-md-3"><strong>الفاصل:</strong> ${escapeHtml(data.interval || interval)}</div>
            <div class="col-md-3" title="${escapeHtml(data.analysis_time || "")}"><strong>وقت التحليل:</strong> ${escapeHtml(data.analysis_time_hms || "--:--:--")}</div>
          </div>
          <hr>
          <div class="row g-3">
            <div class="col-md-3" title="${escapeHtml(data.entry_time || "")}"><strong>وقت الدخول:</strong> ${escapeHtml(data.entry_time_hms || "--:--:--")}</div>
            <div class="col-md-3" title="${escapeHtml(data.exit_time || "")}"><strong>وقت الخروج:</strong> ${escapeHtml(data.exit_time_hms || "--:--:--")}</div>
            <div class="col-md-3"><strong>مدة الصفقة:</strong> ${escapeHtml(data.duration || "-")}</div>
            <div class="col-md-3"><strong>الإشارة:</strong> ${signalBadge(data.ui_signal, data.confidence)}</div>
            <div class="col-md-3"><strong>الثقة:</strong> ${(typeof data.confidence === "number" ? data.confidence.toFixed(2) : "0.00")}%</div>
          </div>
          <hr>
          <div class="row g-3">
            <div class="col-12"><strong>المؤشرات المختارة:</strong> ${Array.isArray(data.selected_indicators) ? escapeHtml(data.selected_indicators.join(", ")) : ""}</div>
            <div class="col-12"><strong>الدقة الكلية:</strong> ${escapeHtml(String(data.overall_accuracy || 0))}% (عدد الإشارات: ${escapeHtml(String(data.overall_signals || 0))})</div>
          </div>
          <hr>
          <div class="row g-3">
            ${renderIndicators(data.indicator_values)}
          </div>
          <hr>
          <div>
            <strong>دقة كل مؤشر:</strong>
            <ul class="mb-0">
              ${Array.isArray(data.per_indicator_accuracy) ? data.per_indicator_accuracy.map(x =>
                `<li>${escapeHtml(String(x.indicator))}: ${escapeHtml(String(x.accuracy))}% (إشارات: ${escapeHtml(String(x.signals))})</li>`).join("") : ""}
            </ul>
          </div>
        </div>
      </div>
    `;
    results.appendChild(card);
    status.textContent = "تم التحليل.";

    // ---------- DEBUG INFO ----------
    // لو لم يرسل backend debug_info يمكن تفعيل السطر التالي لتجربة عرض debug (أزل التعليقات لاحقًا)
    // if (!data.debug_info) data.debug_info = { entry_candle_time: "FORCE DEBUG", entry_close: 1.2345, macd_hist: 0.0012, macd_value: 0.002, macd_signal: 0.0008, rsi: 52.3, ema50: 1.2330 };

    

  } catch (err) {
    console.error("خطأ أثناء التحليل:", err);
    status.textContent = `خطأ: ${err.message || err}`;
  }
}

// دوال مساعدة

function renderIndicators(vals) {
  if (!vals) return "";
  const parts = [];

  if (vals["EMA50"] !== undefined) {
    parts.push(`<div class="col-md-3"><strong>EMA50:</strong> ${num(vals["EMA50"])}</div>`);
  }
  if (vals["MACD"]) {
    parts.push(`<div class="col-md-3"><strong>MACD:</strong> ${num(vals["MACD"].macd)} | Signal: ${num(vals["MACD"].signal)} | Hist: ${num(vals["MACD"].hist)}</div>`);
  }
  if (vals["Bollinger Bands"]) {
    const bb = vals["Bollinger Bands"];
    parts.push(`<div class="col-md-4"><strong>Bollinger:</strong> U:${num(bb.upper)} M:${num(bb.mid)} L:${num(bb.lower)}</div>`);
  }
  if (vals["RSI"] !== undefined) {
    parts.push(`<div class="col-md-2"><strong>RSI:</strong> ${num(vals["RSI"])}</div>`);
  }
  if (vals["Volume"]) {
    parts.push(`<div class="col-md-3"><strong>Volume:</strong> ${num(vals["Volume"].value)} (MA20: ${num(vals["Volume"].ma20)})</div>`);
  }
  return parts.join("");
}

function num(x) {
  if (x === null || x === undefined || isNaN(Number(x))) return "-";
  return Number(x).toFixed(4);
}

function NumberSafe(x) {
  return (x === null || x === undefined || isNaN(Number(x))) ? 0 : Number(x);
}

function signalBadge(sig, conf) {
  const s = (sig || "HOLD").toUpperCase();
  let cls = "bg-secondary";
  let label = "هولد";
  if (s === "UP") { cls = "bg-success"; label = "صعود"; }
  else if (s === "DOWN") { cls = "bg-danger"; label = "هبوط"; }
  const pct = (typeof conf === "number") ? ` ${conf.toFixed(2)}%` : "";
  return `<span class="badge ${cls}">${label}${pct}</span>`;
}

// تفادي XSS بسيط لمحتوى النصوص القادمة من السيرفر
function escapeHtml(str) {
  if (str === null || str === undefined) return "";
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

 