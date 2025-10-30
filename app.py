from flask import Flask, render_template, request, jsonify
import requests
import pandas as pd
import numpy as np
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo
import math
import os

import logging

# إعداد اللوجينج لإظهار المخرجات في الكونسول
logging.basicConfig(level=logging.INFO, format='%(asctime)s - %(levelname)s - %(message)s')
logger = logging.getLogger(__name__)

app = Flask(__name__)

TWELVE_BASE = "https://api.twelvedata.com/time_series"

INTERVAL_TO_TD = {
    "1min": timedelta(minutes=1),
    "5min": timedelta(minutes=5),
    "15min": timedelta(minutes=15),
    "30min": timedelta(minutes=30),
    "45min": timedelta(minutes=45),
    "1h": timedelta(hours=1),
    "2h": timedelta(hours=2),
    "4h": timedelta(hours=4),
    "1day": timedelta(days=1),
}

def fetch_time_series(api_key: str, symbol: str, interval: str, outputsize: int = 500) -> pd.DataFrame:
    params = {
        "symbol": symbol,
        "interval": interval,
        "outputsize": outputsize,
        "apikey": api_key,
        "format": "JSON",
        "order": "ASC",
    }
    r = requests.get(TWELVE_BASE, params=params, timeout=20)
    r.raise_for_status()
    data = r.json()
    if "values" not in data:
        raise ValueError(data.get("message", "Failed to fetch data"))
    df = pd.DataFrame(data["values"])
    df["datetime"] = pd.to_datetime(df["datetime"])
    # تحويل الأعمدة العددية الأساسية
    for col in ["open", "high", "low", "close"]:
        #df[col] = pd.to_numeric(df.get(col), errors="coerce")
        df[col] = pd.to_numeric(df[col], errors="coerce")
    # بعض الأزواج (خصوصًا الفوركس) قد لا تحتوي على عمود الحجم في الخطة المجانية
    if "volume" in df.columns:
        df["volume"] = pd.to_numeric(df["volume"], errors="coerce")
    else:
        df["volume"] = np.nan
    # لا نحذف الصفوف لغياب الحجم، فقط نتأكد من OHLC
    df = df.dropna(subset=["open", "high", "low", "close"]).reset_index(drop=True)
    return df

def compute_indicators(df: pd.DataFrame, indicators: list[str]) -> pd.DataFrame:
    if "EMA50" in indicators:
        df["ema50"] = df["close"].ewm(span=50, adjust=False).mean()

    if "MACD" in indicators:
        ema12 = df["close"].ewm(span=12, adjust=False).mean()
        ema26 = df["close"].ewm(span=26, adjust=False).mean()
        macd = ema12 - ema26
        signal = macd.ewm(span=9, adjust=False).mean()
        hist = macd - signal
        df["macd"] = macd
        df["macd_signal"] = signal
        df["macd_hist"] = hist
        # لتطبيع قوة MACD نضيف انحراف معياري متحرك
        df["macd_hist_std50"] = df["macd_hist"].rolling(50).std(ddof=0)

    if "Bollinger Bands" in indicators:
        n = 20
        ma = df["close"].rolling(window=n).mean()
        std = df["close"].rolling(window=n).std(ddof=0)
        df["bb_mid"] = ma
        df["bb_upper"] = ma + 2 * std
        df["bb_lower"] = ma - 2 * std

    if "RSI" in indicators:
        n = 14
        delta = df["close"].diff()
        gain = (delta.where(delta > 0, 0.0)).rolling(n).mean()
        loss = (-delta.where(delta < 0, 0.0)).rolling(n).mean()
        rs = gain / loss.replace(0, np.nan)
        df["rsi"] = 100 - (100 / (1 + rs))

    return df

def signal_from_row(row, selected: set) -> str | None:
    conditions_buy = []
    conditions_sell = []

    if "EMA50" in selected and "ema50" in row and not pd.isna(row["ema50"]):
        conditions_buy.append(row["close"] > row["ema50"])
        conditions_sell.append(row["close"] < row["ema50"]) 

    if "MACD" in selected and "macd_hist" in row and not pd.isna(row["macd_hist"]):
        conditions_buy.append(row["macd_hist"] > 0)
        conditions_sell.append(row["macd_hist"] < 0)

    if "RSI" in selected and "rsi" in row and not pd.isna(row["rsi"]):
        conditions_buy.append(row["rsi"] > 50)
        conditions_sell.append(row["rsi"] < 50)

    if "Bollinger Bands" in selected and "bb_mid" in row and not pd.isna(row["bb_mid"]):
        conditions_buy.append(row["close"] > row["bb_mid"])
        conditions_sell.append(row["close"] < row["bb_mid"]) 

    if "Volume" in selected and "vol_ma20" in row and not pd.isna(row["vol_ma20"]) and not pd.isna(row.get("volume", np.nan)):
        conditions_buy.append(row["volume"] >= row["vol_ma20"])
        conditions_sell.append(row["volume"] < row["vol_ma20"]) 

    if len(conditions_buy) == 0:
        return None

    if all(conditions_buy) and not all(conditions_sell):
        return "CALL"
    if all(conditions_sell) and not all(conditions_buy):
        return "PUT"
    return None


def decide_signal_with_confidence(row, selected: set):
    # نحسب قوة مستمرة لكل مؤشر في [-1, 1] بحيث الإشارة الموجبة = صعود والسالبة = هبوط
    strengths = []

    # EMA50: نسبة الانحراف عن EMA50 مطبّعة إلى ±1 عند ±2%
    if "EMA50" in selected and "ema50" in row and not pd.isna(row["ema50"]):
        if row["ema50"] and not pd.isna(row["close"]):
            dev = (row["close"] - row["ema50"]) / row["ema50"]
            mag = max(min(abs(dev) / 0.02, 1.0), 0.0)
            strengths.append(mag if dev > 0 else -mag)

    # MACD: نطبّع بالانحراف المعياري المتحرك إن توفر، وإلا بمقياس صغير نسبيًا من السعر
    if "MACD" in selected and "macd_hist" in row and not pd.isna(row["macd_hist"]):
        hist = row["macd_hist"]
        scale = row.get("macd_hist_std50", np.nan)
        if not pd.isna(scale) and scale > 0:
            x = max(min(abs(hist) / (2.0 * scale), 1.0), 0.0)  # داخل ±2σ يصل إلى 0.5 تقريبًا
        else:
            denom = max(row.get("close", 1.0) * 0.002, 1e-9)
            x = max(min(abs(hist) / denom, 1.0), 0.0)
        strengths.append(x if hist > 0 else -x)

    # RSI: المسافة عن 50 مطبّعة إلى ±1 عند 20 نقطة
    if "RSI" in selected and "rsi" in row and not pd.isna(row["rsi"]):
        dev = (row["rsi"] - 50.0) / 20.0
        dev = max(min(dev, 1.0), -1.0)
        strengths.append(dev)

    # Bollinger: التطبيع ب 2*std (أي نطاق البولنجر)
    if "Bollinger Bands" in selected and "bb_mid" in row and not pd.isna(row["bb_mid"]):
        if ("bb_upper" in row and not pd.isna(row["bb_upper"])) and ("bb_mid" in row and not pd.isna(row["bb_mid"])):
            std2 = (row["bb_upper"] - row["bb_mid"])  # هذا يساوي 2*std
            if std2 and not pd.isna(std2) and std2 > 0:
                dev = (row["close"] - row["bb_mid"]) / std2
                dev = max(min(dev, 1.0), -1.0)
                strengths.append(dev)

    # Volume: نسبة الحجم إلى المتوسط -1 مطبّعة عند ±100%
    if "Volume" in selected and "vol_ma20" in row and not pd.isna(row.get("volume", np.nan)) and not pd.isna(row["vol_ma20"]):
        ratio = (row["volume"] / row["vol_ma20"]) - 1.0
        mag = max(min(ratio, 1.0), -1.0)
        strengths.append(mag)

    if not strengths:
        return {"ui_signal": "HOLD", "confidence": 0.0}

    # نحدد الاتجاه بناءً على مجموع الإشارات
    total = sum(strengths)
    avg_abs = sum(abs(s) for s in strengths) / len(strengths)

    if total > 0.1:
        direction = "UP"
    elif total < -0.1:
        direction = "DOWN"
    else:
        direction = "HOLD"

    # نحول القوة إلى نسبة مئوية ناعمة باستخدام سيجمويد لضبط النطاق
    k = 1.5
    base = (1.0 / (1.0 + math.exp(-k * (avg_abs * (1 if direction != 'HOLD' else 0)))))  # 0..1
    conf_pct = round(base * 100.0, 2)
    return {"ui_signal": direction, "confidence": conf_pct}

def backtest_accuracy(df: pd.DataFrame, indicators: list[str], horizon: int = 1) -> dict:
    sel = set(indicators)
    if "Volume" in sel:
        df["vol_ma20"] = df["volume"].rolling(20).mean()

    hits = 0
    total = 0
    for i in range(len(df) - horizon):
        row = df.iloc[i]
        sig = signal_from_row(row, sel)
        if sig is None:
            continue
        entry_close = df.iloc[i]["close"]
        exit_close = df.iloc[i + horizon]["close"]
        total += 1
        if sig == "CALL" and exit_close > entry_close:
            hits += 1
        if sig == "PUT" and exit_close < entry_close:
            hits += 1

    acc = (hits / total) * 100 if total > 0 else 0.0
    return {"hits": hits, "total": total, "accuracy": round(acc, 2)}

def individual_indicator_accuracy(df: pd.DataFrame, indicators: list[str], horizon: int = 1) -> list[dict]:
    results = []
    for ind in indicators:
        res = backtest_accuracy(df.copy(), [ind], horizon=horizon)
        results.append({"indicator": ind, "accuracy": res["accuracy"], "signals": res["total"]})
    return results

@app.route("/")
def index():
    logger.info("تم طلب الصفحة الرئيسية")
    return render_template("index.html")

@app.route("/analyze", methods=["POST"])
def analyze():
    logger.info("تم طلب التحليل")
    data = request.get_json(force=True)
    api_key = data.get("api_key", "").strip()
    symbol = data.get("symbol", "EUR/USD").strip()
    interval = data.get("interval", "1min").strip()
    indicators = data.get("indicators", [])
    outputsize = int(data.get("outputsize", 300))
    use_current_candle = bool(data.get("use_current_candle", False))
    # horizon from client (default 3 for short intervals else 2)
    try:
        horizon = int(data.get("horizon", 3))
        if horizon < 1:
            horizon = 1
    except Exception:
        horizon = 3

    if not api_key:
        return jsonify({"error": "يرجى إدخال مفتاح Twelve Data API"}), 400

    try:
        df = fetch_time_series(api_key, symbol, interval, outputsize=outputsize)
        df = compute_indicators(df, indicators)

        if "Volume" in indicators:
            df["vol_ma20"] = df["volume"].rolling(20).mean()

        if (not use_current_candle and len(df) < 2) or (use_current_candle and len(df) < 1):
            return jsonify({"error": "بيانات غير كافية للتحليل"}), 400

        last_idx = (len(df) - 1) if use_current_candle else (len(df) - 2)
        entry_row = df.iloc[last_idx]
        exit_row = df.iloc[last_idx + 1] if (last_idx + 1) < len(df) else df.iloc[last_idx]

        signal = signal_from_row(entry_row, set(indicators))

        bt = backtest_accuracy(df.iloc[:-1].copy(), indicators, horizon=horizon)
        per_ind = individual_indicator_accuracy(df.iloc[:-1].copy(), indicators, horizon=horizon)
        top = max(per_ind, key=lambda x: x["accuracy"]) if per_ind else None

        # حساب إشارة الواجهة بثقة مستمرة ثم مزجها بخفة مع دقة الباك تست لزيادة مصداقية النسبة
        ui_sig = decide_signal_with_confidence(entry_row, set(indicators))
        scale = 0.5 + (bt["accuracy"] / 200.0)  # بين 0.5 و 1.0
        ui_sig["confidence"] = round(float(ui_sig.get("confidence", 0.0)) * scale, 2)

        indicator_values = {}
        if "EMA50" in indicators:
            indicator_values["EMA50"] = try_float(entry_row.get("ema50"))
        if "MACD" in indicators:
            indicator_values["MACD"] = {
                "macd": try_float(entry_row.get("macd")),
                "signal": try_float(entry_row.get("macd_signal")),
                "hist": try_float(entry_row.get("macd_hist")),
            }
        if "Bollinger Bands" in indicators:
            indicator_values["Bollinger Bands"] = {
                "upper": try_float(entry_row.get("bb_upper")),
                "mid": try_float(entry_row.get("bb_mid")),
                "lower": try_float(entry_row.get("bb_lower")),
            }
        if "RSI" in indicators:
            indicator_values["RSI"] = try_float(entry_row.get("rsi"))
        if "Volume" in indicators:
            indicator_values["Volume"] = {
                "value": try_float(entry_row.get("volume")),
                "ma20": try_float(entry_row.get("vol_ma20")),
            }

        tz_pal = ZoneInfo("Asia/Gaza")
        # وقت التحليل (حقيقي الآن)
        analysis_dt = datetime.now(tz=tz_pal)
        analysis_time = analysis_dt.isoformat(timespec="seconds")
        # دخول الصفقة: بداية الدقيقة التالية لوقت التحليل
        start_of_min = analysis_dt.replace(second=0, microsecond=0)
        planned_entry_dt = start_of_min + timedelta(minutes=1)
        # مدة الصفقة حسب الفاصل الزمني
        duration_td = INTERVAL_TO_TD.get(interval, timedelta(minutes=1))
        planned_exit_dt = planned_entry_dt + (duration_td * horizon)
        # صيَغ ISO
        entry_time = planned_entry_dt.isoformat()
        exit_time = planned_exit_dt.isoformat()
        duration_str = str(duration_td * horizon)
        # صيغ HH:MM:SS لسهولة القراءة
        analysis_time_hms = analysis_dt.strftime("%H:%M:%S")
        entry_time_hms = planned_entry_dt.strftime("%H:%M:%S")
        exit_time_hms = planned_exit_dt.strftime("%H:%M:%S")
        #----------------------------------------------------
                # معلومات Debug للتحقق من الاتجاه
        debug_info = {
            "entry_candle_time": entry_row.get("datetime", "").isoformat() if hasattr(entry_row.get("datetime", ""), "isoformat") else str(entry_row.get("datetime", "")),
            "entry_close": try_float(entry_row.get("close")),
            "macd_hist": try_float(entry_row.get("macd_hist")),
            "macd_value": try_float(entry_row.get("macd")),
            "macd_signal": try_float(entry_row.get("macd_signal")),
            "rsi": try_float(entry_row.get("rsi")),
            "ema50": try_float(entry_row.get("ema50")),
        }

        return jsonify({
            "analysis_time": analysis_time,
            "symbol": symbol,
            "interval": interval,
            "entry_time": entry_time,
            "exit_time": exit_time,
            "entry_time_hms": entry_time_hms,
            "exit_time_hms": exit_time_hms,
            "analysis_time_hms": analysis_time_hms,
            "duration": duration_str,
            "selected_indicators": indicators,
            "signal": signal,
            "ui_signal": ui_sig.get("ui_signal"),
            "confidence": ui_sig.get("confidence"),
            "indicator_values": indicator_values,
            "overall_accuracy": bt["accuracy"],
            "overall_signals": bt["total"],
            "per_indicator_accuracy": per_ind,
            "top_accuracy": top,
            "debug_info": debug_info,  # ← أضف هذا
        })

       

    except Exception as e:
        return jsonify({"error": str(e)}), 500

def try_float(x):
    try:
        if x is None or (isinstance(x, float) and (math.isnan(x) or math.isinf(x))):
            return None
        return float(x)
    except Exception:
        return None

if __name__ == "__main__":
    port = int(os.environ.get("PORT", "5000"))
    app.run(host="0.0.0.0", port=port, debug=bool(os.environ.get("FLASK_DEBUG", "")))

