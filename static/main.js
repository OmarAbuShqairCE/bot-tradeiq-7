async function analyze() {
  const apiKey = document.getElementById("api-key").value.trim();
  const symbol = document.getElementById("symbol").value.trim();
  const interval = document.getElementById("interval").value;
  const horizon = parseInt(document.getElementById("horizon").value || "3", 10);
  const indicators = [];
  if (document.getElementById("ind-macd").checked) indicators.push("MACD");
  if (document.getElementById("ind-bb").checked) indicators.push("Bollinger Bands");
  if (document.getElementById("ind-ema50").checked) indicators.push("EMA50");
  if (document.getElementById("ind-rsi").checked) indicators.push("RSI");
  if (document.getElementById("ind-volume").checked) indicators.push("Volume");

  const status = document.getElementById("status");
  const results = document.getElementById("results");
  const topBadge = document.getElementById("top-accuracy-badge");

  results.innerHTML = "";
  topBadge.classList.add("d-none");
  status.textContent = "جاري التحليل...";

  try {
    const resp = await fetch("/analyze", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        api_key: apiKey,
        symbol,
        interval,
        horizon,
        indicators,
        outputsize: 400
      })
    });
    const data = await resp.json();
    if (!resp.ok) {
      throw new Error(data.error || "فشل التحليل");
    }

    if (data.top_accuracy && typeof data.top_accuracy.accuracy === "number") {
      topBadge.textContent = `أعلى دقة: ${data.top_accuracy.indicator} = ${data.top_accuracy.accuracy}%`;
      topBadge.classList.remove("d-none");
    }

    const card = document.createElement("div");
    card.className = "col-12";
    card.innerHTML = `
      <div class="card">
        <div class="card-body">
          <div class="d-flex justify-content-between flex-wrap gap-2">
            <div class="col-md-3"><strong>زوج العملات:</strong> ${data.symbol}</div>
            <div class="col-md-3"><strong>الفاصل:</strong> ${data.interval}</div>
            <div class="col-md-3" title="${data.analysis_time}"><strong>وقت التحليل:</strong> ${data.analysis_time_hms || "--:--:--"}</div>
          </div>
          <hr>
          <div class="row g-3">
            <div class="col-md-3" title="${data.entry_time}"><strong>وقت الدخول:</strong> ${data.entry_time_hms || "--:--:--"}</div>
            <div class="col-md-3" title="${data.exit_time}"><strong>وقت الخروج:</strong> ${data.exit_time_hms || "--:--:--"}</div>
            <div class="col-md-3"><strong>مدة الصفقة:</strong> ${data.duration}</div>
            <div class="col-md-3"><strong>الإشارة:</strong> ${signalBadge(data.ui_signal, data.confidence)}</div>
            <div class="col-md-3"><strong>الثقة:</strong> ${(typeof data.confidence === "number" ? data.confidence.toFixed(2) : "0.00")}%</div>
          </div>
          <hr>
          <div class="row g-3">
            <div class="col-12"><strong>المؤشرات المختارة:</strong> ${data.selected_indicators.join(", ")}</div>
            <div class="col-12"><strong>الدقة الكلية:</strong> ${data.overall_accuracy}% (عدد الإشارات: ${data.overall_signals})</div>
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
                `<li>${x.indicator}: ${x.accuracy}% (إشارات: ${x.signals})</li>`).join("") : ""}
            </ul>
          </div>
        </div>
      </div>
    `;
    results.appendChild(card);
    status.textContent = "تم التحليل.";

  } catch (e) {
    status.textContent = e.message;
  }
}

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
  if (x === null || x === undefined || isNaN(x)) return "-";
  return Number(x).toFixed(4);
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

document.getElementById("analyze-btn").addEventListener("click", analyze);

// زر حفظ المفتاح
try {
  const btn = document.getElementById("save-key-btn");
  if (btn) {
    btn.addEventListener("click", () => {
      const input = document.getElementById("api-key");
      const status = document.getElementById("save-key-status");
      const key = (input?.value || "").trim();
      if (!key) { if (status) status.textContent = "أدخل المفتاح أولًا"; return; }
      try {
        localStorage.setItem("td_api_key", key);
        if (status) { status.textContent = "تم الحفظ"; setTimeout(() => status.textContent = "", 2000); }
      } catch (e) {
        if (status) status.textContent = "تعذّر الحفظ";
      }
    });
  }
} catch {}

