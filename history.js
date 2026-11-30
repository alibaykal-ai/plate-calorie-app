// History tab: daily / weekly / monthly averages, trend chart, day list, target and backup.
import { allMeals, deleteMeal, addMeal } from "./store.js";

const $ = (id) => document.getElementById(id);
const TARGET_KEY = "plate.target";
const round = (n) => Math.round(n);
const fmt = (n) => round(n).toLocaleString();
let range = "week";

// ---------- Tabs ----------
document.querySelectorAll(".tabbar button").forEach((b) => {
  b.onclick = () => {
    document.querySelectorAll(".tabbar button").forEach((x) => x.classList.toggle("on", x === b));
    $("addTab").hidden = b.dataset.tab !== "addTab";
    $("historyTab").hidden = b.dataset.tab !== "historyTab";
    if (b.dataset.tab === "historyTab") render();
    window.scrollTo(0, 0);
  };
});
document.querySelectorAll("#rangeSeg button").forEach((b) => {
  b.onclick = () => {
    range = b.dataset.range;
    document.querySelectorAll("#rangeSeg button").forEach((x) => x.classList.toggle("on", x === b));
    render();
  };
});

// ---------- Settings: target + backup ----------
const getTarget = () => Number(localStorage.getItem(TARGET_KEY)) || 0;
$("settingsBtn").addEventListener("click", () => { $("targetInput").value = getTarget() || ""; });
$("saveKeyBtn").addEventListener("click", () => {
  localStorage.setItem(TARGET_KEY, String(Number($("targetInput").value) || ""));
  if (!$("historyTab").hidden) render();
});

$("exportBtn").onclick = async () => {
  const meals = await allMeals();
  const blob = new Blob([JSON.stringify({ app: "plate", version: 1, meals }, null, 1)], { type: "application/json" });
  const file = new File([blob], `plate-backup-${dayKey(new Date())}.json`, { type: "application/json" });
  if (navigator.canShare?.({ files: [file] })) {
    await navigator.share({ files: [file] }).catch(() => {});
  } else {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob); a.download = file.name; a.click();
  }
};

$("importInput").onchange = async (e) => {
  const f = e.target.files?.[0];
  if (!f) return;
  try {
    const data = JSON.parse(await f.text());
    const existing = new Set((await allMeals()).map((m) => m.time));
    let added = 0;
    for (const m of data.meals || []) {
      if (existing.has(m.time)) continue; // skip duplicates
      const { id, ...rest } = m;
      await addMeal(rest); added++;
    }
    alert(`Imported ${added} meal${added === 1 ? "" : "s"}.`);
    render();
  } catch {
    alert("That file couldn't be read as a Plate backup.");
  }
  e.target.value = "";
};

// ---------- Data ----------
function dayKey(d) {
  const x = new Date(d);
  return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, "0")}-${String(x.getDate()).padStart(2, "0")}`;
}
const startOfDay = (d) => { const x = new Date(d); x.setHours(0, 0, 0, 0); return x; };
const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };

function groupByDay(meals) {
  const days = new Map();
  for (const m of meals) {
    const k = dayKey(m.time);
    const d = days.get(k) || { key: k, date: startOfDay(m.time), calories: 0, protein_g: 0, carbs_g: 0, fat_g: 0, meals: [] };
    d.calories += m.calories; d.protein_g += m.protein_g; d.carbs_g += m.carbs_g; d.fat_g += m.fat_g;
    d.meals.push(m);
    days.set(k, d);
  }
  return days;
}

const mean = (arr) => (arr.length ? arr.reduce((s, x) => s + x, 0) / arr.length : null);

// Build the points shown in the chart for the selected range.
// Week / month: one bar per day. Year: one bar per month (average of logged days).
function buildSeries(days, today) {
  if (range === "year") {
    const pts = [];
    for (let i = 11; i >= 0; i--) {
      const m = new Date(today.getFullYear(), today.getMonth() - i, 1);
      const inMonth = [...days.values()].filter((d) => d.date.getFullYear() === m.getFullYear() && d.date.getMonth() === m.getMonth());
      pts.push({
        label: m.toLocaleDateString([], { month: "narrow" }),
        long: m.toLocaleDateString([], { month: "long", year: "numeric" }),
        value: mean(inMonth.map((d) => d.calories)),
        n: inMonth.length,
      });
    }
    return pts;
  }
  const n = range === "week" ? 7 : 30;
  const pts = [];
  for (let i = n - 1; i >= 0; i--) {
    const d = addDays(today, -i);
    const day = days.get(dayKey(d));
    // 7-day rolling average over the days that have entries.
    const window = [];
    for (let j = 0; j < 7; j++) { const w = days.get(dayKey(addDays(d, -j))); if (w) window.push(w.calories); }
    pts.push({
      label: range === "week" ? d.toLocaleDateString([], { weekday: "narrow" }) : (d.getDate() % 5 === 1 ? String(d.getDate()) : ""),
      long: d.toLocaleDateString([], { weekday: "short", day: "numeric", month: "short" }),
      value: day ? day.calories : null,
      avg: mean(window),
    });
  }
  return pts;
}

function periodDays(days, today, offset) {
  const n = range === "week" ? 7 : range === "month" ? 30 : 365;
  const end = addDays(today, -n * offset);
  const start = addDays(end, -(n - 1));
  return [...days.values()].filter((d) => d.date >= start && d.date <= end);
}

// ---------- Render ----------
export async function render() {
  const meals = await allMeals();
  const days = groupByDay(meals);
  const today = startOfDay(new Date());
  const target = getTarget();
  const word = range === "week" ? "week" : range === "month" ? "30 days" : "year";

  const cur = periodDays(days, today, 0);
  const prev = periodDays(days, today, 1);
  const avg = mean(cur.map((d) => d.calories));
  const prevAvg = mean(prev.map((d) => d.calories));

  $("avgVal").textContent = avg == null ? "–" : `${fmt(avg)}`;
  if (avg == null) $("avgSub").textContent = "No meals logged yet";
  else if (prevAvg == null) $("avgSub").textContent = `kcal · ${cur.length} logged day${cur.length === 1 ? "" : "s"}`;
  else {
    const diff = avg - prevAvg;
    $("avgSub").textContent = `kcal · ${diff >= 0 ? "▲" : "▼"} ${fmt(Math.abs(diff))} vs previous ${word === "year" ? "year" : word}`;
  }

  if (target) {
    $("targetLabel").textContent = "Days on target";
    const on = cur.filter((d) => d.calories <= target).length;
    $("onTargetVal").textContent = cur.length ? `${on}/${cur.length}` : "–";
    $("onTargetSub").textContent = `at or under ${fmt(target)} kcal`;
  } else {
    $("targetLabel").textContent = "Logged days";
    $("onTargetVal").textContent = String(cur.length);
    $("onTargetSub").textContent = "Set a target in ⚙︎";
  }

  $("avgP").textContent = cur.length ? `${round(mean(cur.map((d) => d.protein_g)))} g` : "–";
  $("avgC").textContent = cur.length ? `${round(mean(cur.map((d) => d.carbs_g)))} g` : "–";
  $("avgF").textContent = cur.length ? `${round(mean(cur.map((d) => d.fat_g)))} g` : "–";

  const pts = buildSeries(days, today);
  $("chartTitle").textContent = range === "year" ? "Average calories per day, by month" : "Calories per day";
  drawChart(pts, target);
  renderDays(cur);
}

function drawChart(pts, target) {
  const showAvg = range !== "year";
  const legend = [`<span><i class="sw-bar"></i>${range === "year" ? "Monthly average" : "Daily total"}</span>`];
  if (showAvg) legend.push('<span><i class="sw-avg"></i>7-day average</span>');
  if (target) legend.push('<span><i class="sw-target"></i>Target</span>');
  $("chartLegend").innerHTML = legend.join("");

  const W = 340, H = 190, L = 34, R = 6, T = 8, B = 20;
  const pw = W - L - R, ph = H - T - B;
  const values = pts.flatMap((p) => [p.value, p.avg]).filter((v) => v != null);
  if (!values.length) {
    $("chart").innerHTML = `<svg viewBox="0 0 ${W} ${H}"><text class="empty" x="${W / 2}" y="${H / 2}" text-anchor="middle">Log a meal to see your trend</text></svg>`;
    return;
  }
  const { top, step } = niceScale(Math.max(...values, target || 0) * 1.05);
  const y = (v) => T + ph - (v / top) * ph;
  const slot = pw / pts.length;
  const bw = Math.max(3, Math.min(28, slot - 2)); // 2px gap between bars
  const x = (i) => L + slot * i + slot / 2;

  let s = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${$("chartTitle").textContent}">`;
  for (let v = 0; v <= top; v += step) {
    const yy = y(v);
    s += `<line class="grid" x1="${L}" x2="${W - R}" y1="${yy}" y2="${yy}"/>`;
    s += `<text class="axis" x="${L - 5}" y="${yy + 3}" text-anchor="end">${v >= 1000 ? (v / 1000).toFixed(v % 1000 ? 1 : 0) + "k" : round(v)}</text>`;
  }
  pts.forEach((p, i) => {
    if (p.label) s += `<text class="axis" x="${x(i)}" y="${H - 5}" text-anchor="middle">${p.label}</text>`;
    if (p.value == null) return;
    const h = Math.max(1, T + ph - y(p.value));
    s += `<path class="bar" d="${barPath(x(i) - bw / 2, T + ph - h, bw, h, Math.min(4, bw / 2))}"/>`;
  });
  if (target) s += `<line class="target" x1="${L}" x2="${W - R}" y1="${y(target)}" y2="${y(target)}"/>`;
  if (showAvg) {
    const line = pts.map((p, i) => (p.avg == null ? null : `${x(i)},${y(p.avg)}`));
    // Break the line where there is no data.
    const segs = []; let cur = [];
    for (const pt of line) { if (pt) cur.push(pt); else if (cur.length) { segs.push(cur); cur = []; } }
    if (cur.length) segs.push(cur);
    for (const seg of segs) s += seg.length > 1 ? `<polyline class="avg" points="${seg.join(" ")}"/>` : "";
  }
  pts.forEach((p, i) => { s += `<rect class="hit" data-i="${i}" x="${L + slot * i}" y="${T}" width="${slot}" height="${ph}"/>`; });
  s += "</svg>";
  $("chart").innerHTML = s;

  const tip = $("tip");
  const svg = $("chart").querySelector("svg");
  const show = (ev) => {
    const r = ev.target.closest(".hit"); if (!r) return;
    const p = pts[Number(r.dataset.i)];
    const lines = [p.long, p.value == null ? "nothing logged" : `${fmt(p.value)} kcal${range === "year" ? `/day · ${p.n} day${p.n === 1 ? "" : "s"}` : ""}`];
    if (showAvg && p.avg != null) lines.push(`7-day avg ${fmt(p.avg)}`);
    tip.innerHTML = lines.join("<br>");
    const box = svg.getBoundingClientRect(), fig = $("chart").parentElement.getBoundingClientRect();
    const scale = box.width / W;
    const vy = p.value != null ? y(Math.max(p.value, p.avg || 0)) : T + ph / 2;
    tip.style.left = `${box.left - fig.left + x(Number(r.dataset.i)) * scale}px`;
    tip.style.top = `${box.top - fig.top + vy * scale - 6}px`;
    tip.hidden = false;
    svg.querySelectorAll(".bar").forEach((b) => b.classList.add("dim"));
  };
  const hide = () => { tip.hidden = true; svg.querySelectorAll(".bar").forEach((b) => b.classList.remove("dim")); };
  svg.addEventListener("pointerover", show);
  svg.addEventListener("pointerdown", show);
  svg.addEventListener("pointerleave", hide);
}

// Round tick steps (250, 500, 1000…) with at most 5 gridlines.
function niceScale(v) {
  const step = [100, 250, 500, 1000, 2000, 5000].find((s) => v / s <= 4) || 10000;
  return { step, top: Math.max(step, Math.ceil(v / step) * step) };
}

// Bar with rounded top corners, square at the baseline.
function barPath(x, y, w, h, r) {
  r = Math.min(r, h);
  return `M${x},${y + h} V${y + r} Q${x},${y} ${x + r},${y} H${x + w - r} Q${x + w},${y} ${x + w},${y + r} V${y + h} Z`;
}

function renderDays(days) {
  const list = $("dayList");
  list.innerHTML = "";
  const sorted = [...days].sort((a, b) => b.date - a.date).slice(0, 31); // keep the list short
  if (!sorted.length) { list.innerHTML = '<li class="muted" style="padding:12px 0">No meals in this period.</li>'; return; }
  for (const d of sorted) {
    const li = document.createElement("li");
    const det = document.createElement("details");
    det.innerHTML = `<summary><span>${d.date.toLocaleDateString([], { weekday: "short", day: "numeric", month: "short" })}</span><strong>${fmt(d.calories)} kcal</strong></summary>`;
    for (const m of d.meals.sort((a, b) => a.time - b.time)) {
      const row = document.createElement("div");
      row.className = "meal";
      const t = new Date(m.time).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
      row.innerHTML = `<span></span><span>${fmt(m.calories)} <button>Delete</button></span>`;
      row.firstChild.textContent = `${m.mealType ? m.mealType + " " : ""}${t} · ${m.items.map((i) => i.name).slice(0, 3).join(", ")}`;
      row.querySelector("button").onclick = async () => {
        if (!confirm("Delete this meal?")) return;
        await deleteMeal(m.id);
        render();
      };
      det.appendChild(row);
    }
    li.appendChild(det);
    list.appendChild(li);
  }
}
