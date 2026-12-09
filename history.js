// History tab: daily / weekly / monthly averages, trend chart, day list, target and backup.
import { allMeals, deleteMeal, addMeal, putMeal, appDay } from "./store.js";

const $ = (id) => document.getElementById(id);
const TARGET_KEY = "plate.target";
const round = (n) => Math.round(n);
const fmt = (n) => round(n).toLocaleString();
let range = "week";

// ---------- Tabs ----------
document.querySelectorAll(".tabbar button[data-tab]").forEach((b) => {
  b.onclick = () => {
    document.querySelectorAll(".tabbar button[data-tab]").forEach((x) => x.classList.toggle("on", x === b));
    $("addTab").hidden = b.dataset.tab !== "addTab";
    $("historyTab").hidden = b.dataset.tab !== "historyTab";
    if (b.dataset.tab === "historyTab") render();
    document.getElementById("scroller").scrollTo(0, 0);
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
  const file = new File([blob], `calorie-counter-backup-${dayKey(new Date())}.json`, { type: "application/json" });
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
    alert("That file couldn't be read as a Calorie Counter backup.");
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
    const k = dayKey(appDay(m.time)); // before 4 am counts toward the day before
    const d = days.get(k) || { key: k, date: startOfDay(appDay(m.time)), calories: 0, protein_g: 0, carbs_g: 0, fat_g: 0, meals: [] };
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
        ...macroKcal(inMonth),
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
    pts.push({
      label: range === "week" ? d.toLocaleDateString([], { day: "numeric", month: "numeric" }) : (d.getDate() % 5 === 1 ? String(d.getDate()) : ""),
      long: d.toLocaleDateString([], { weekday: "short", day: "numeric", month: "short" }),
      value: day ? day.calories : null,
      ...macroKcal(day ? [day] : []),
    });
  }
  return pts;
}

// Split calories into carbs / protein / fat (4 / 4 / 9 kcal per gram), scaled to the logged total.
function macroKcal(list) {
  if (!list.length) return { carbs: 0, protein: 0, fat: 0, carbs_g: 0, protein_g: 0, fat_g: 0 };
  const g = (k) => mean(list.map((d) => d[k]));
  const c = g("carbs_g") * 4, p = g("protein_g") * 4, f = g("fat_g") * 9, total = g("calories");
  const sum = c + p + f, k = sum > 0 ? total / sum : 0;
  return { carbs: c * k, protein: p * k, fat: f * k, carbs_g: g("carbs_g"), protein_g: g("protein_g"), fat_g: g("fat_g") };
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
  const today = startOfDay(appDay(Date.now()));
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
  $("chartTitle").textContent = "Calorie intake";
  $("chartGoal").textContent = target ? `Goal ${fmt(target)} kcal` : "";
  $("chartAvg").textContent = avg == null ? "–" : fmt(avg);
  $("chartAvgLabel").textContent = range === "week" ? "avg · last 7 days" : range === "month" ? "avg · last 30 days" : "avg · last 12 months";
  drawChart(pts, target);
  renderDays(cur);
}

const MACROS = [ // bottom → top
  { key: "fat", label: "Fat" },
  { key: "protein", label: "Protein" },
  { key: "carbs", label: "Carbs" },
];

function drawChart(pts, target) {
  const legend = [...MACROS].reverse().map((m) => `<span><i class="sw sw-${m.key}"></i>${m.label}</span>`);
  if (target) legend.push('<span><i class="sw-target"></i>Goal</span>');
  $("chartLegend").innerHTML = legend.join("");

  const W = 340, H = 200, L = 34, R = 6, T = 8, B = 22;
  const pw = W - L - R, ph = H - T - B;
  const values = pts.map((p) => p.value).filter((v) => v != null);
  if (!values.length) {
    $("chart").innerHTML = `<svg viewBox="0 0 ${W} ${H}"><text class="empty" x="${W / 2}" y="${H / 2}" text-anchor="middle">Log a meal to see your trend</text></svg>`;
    return;
  }
  const { top, step } = niceScale(Math.max(...values, target || 0) * 1.05);
  const y = (v) => T + ph - (v / top) * ph;
  const slot = pw / pts.length;
  const bw = Math.max(4, Math.min(30, slot * 0.62));
  const x = (i) => L + slot * i + slot / 2;
  const GAP = pts.length > 12 ? 1 : 2; // surface gap between stacked segments

  let s = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Calories per ${range === "year" ? "month" : "day"} split by carbs, protein and fat">`;
  for (let v = 0; v <= top; v += step) {
    const yy = y(v);
    s += `<line class="grid" x1="${L}" x2="${W - R}" y1="${yy}" y2="${yy}"/>`;
    s += `<text class="axis" x="${L - 5}" y="${yy + 3}" text-anchor="end">${v >= 1000 ? (v / 1000).toFixed(v % 1000 ? 1 : 0) + "k" : round(v)}</text>`;
  }
  pts.forEach((p, i) => {
    if (p.label) s += `<text class="axis" x="${x(i)}" y="${H - 6}" text-anchor="middle">${p.label}</text>`;
    if (p.value == null) return;
    const x0 = x(i) - bw / 2;
    const segs = MACROS.map((m) => ({ ...m, v: p[m.key] })).filter((m) => m.v > 0);
    if (!segs.length) segs.push({ key: "fat", v: p.value }); // no macro data: one plain bar
    let base = 0;
    segs.forEach((m, j) => {
      const y1 = y(base), y2 = y(base + m.v);
      const h = Math.max(1, y1 - y2 - (j < segs.length - 1 ? GAP : 0));
      const topSeg = j === segs.length - 1;
      s += topSeg
        ? `<path class="seg seg-${m.key}" d="${barPath(x0, y1 - h, bw, h, Math.min(4, bw / 2))}"/>`
        : `<rect class="seg seg-${m.key}" x="${x0}" y="${y1 - h}" width="${bw}" height="${h}"/>`;
      base += m.v;
    });
  });
  if (target) s += `<line class="target" x1="${L}" x2="${W - R}" y1="${y(target)}" y2="${y(target)}"/>`;
  pts.forEach((p, i) => { s += `<rect class="hit" data-i="${i}" x="${L + slot * i}" y="${T}" width="${slot}" height="${ph}"/>`; });
  s += "</svg>";
  $("chart").innerHTML = s;

  const tip = $("tip");
  const svg = $("chart").querySelector("svg");
  const show = (ev) => {
    const r = ev.target.closest(".hit"); if (!r) return;
    const i = Number(r.dataset.i), p = pts[i];
    const lines = [`<strong>${p.long}</strong>`];
    if (p.value == null) lines.push("nothing logged");
    else {
      lines.push(`${fmt(p.value)} kcal${range === "year" ? `/day avg · ${p.n} day${p.n === 1 ? "" : "s"}` : ""}`);
      if (p.carbs_g || p.protein_g || p.fat_g) lines.push(`Carbs ${round(p.carbs_g)} g`, `Protein ${round(p.protein_g)} g`, `Fat ${round(p.fat_g)} g`);
    }
    tip.innerHTML = lines.join("<br>");
    const box = svg.getBoundingClientRect(), fig = $("chart").parentElement.getBoundingClientRect();
    const scale = box.width / W;
    const vy = p.value != null ? y(p.value) : T + ph / 2;
    const left = Math.min(Math.max(box.left - fig.left + x(i) * scale, 110), fig.width - 110);
    tip.style.left = `${left}px`;
    tip.style.top = `${box.top - fig.top + vy * scale - 6}px`;
    tip.hidden = false;
    svg.querySelectorAll(".hit").forEach((h) => h.classList.toggle("on", h === r));
  };
  const hide = () => { tip.hidden = true; svg.querySelectorAll(".hit").forEach((h) => h.classList.remove("on")); };
  svg.addEventListener("pointerover", show);
  svg.addEventListener("pointerdown", show);
  // Press and slide along the bars to scrub through days.
  svg.addEventListener("pointermove", (ev) => { const el = document.elementFromPoint(ev.clientX, ev.clientY); if (el?.closest?.(".hit")) show({ target: el }); });
  svg.addEventListener("contextmenu", (ev) => ev.preventDefault());
  svg.addEventListener("pointerleave", hide);
}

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
      row.innerHTML = `${m.thumb ? '<img class="thumb sm" alt="">' : ""}<span class="meal-desc"></span><span>${fmt(m.calories)} ${localStorage.getItem("plate.healthShortcut") && localStorage.getItem("plate.healthButtons") === "1" ? '<button class="health" aria-label="Send to Apple Health">♥ Health</button>' : ""}<button class="fav" aria-label="${m.fav ? "Remove from favorites" : "Add to favorites"}" aria-pressed="${!!m.fav}">${m.fav ? "★" : "☆"}</button><button class="edit">Edit</button><button class="del">Delete</button></span>`;
      if (m.thumb) row.querySelector("img").src = m.thumb;
      row.querySelector(".meal-desc").textContent = `${m.mealType ? m.mealType + " " : ""}${t} · ${m.items.map((i) => i.name).slice(0, 3).join(", ")}`;
      row.querySelector(".health")?.addEventListener("click", () => window.dispatchEvent(new CustomEvent("plate:health", { detail: m })));
      row.querySelector(".fav").onclick = async () => { await putMeal({ ...m, fav: !m.fav }); render(); };
      row.querySelector(".edit").onclick = () => window.dispatchEvent(new CustomEvent("plate:edit", { detail: m }));
      row.querySelector(".del").onclick = async () => {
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
