import { ORDER, parseCsv, plan, toRows, type Row } from "./plan";

const $ = <T extends HTMLElement = HTMLElement>(sel: string) => document.querySelector(sel) as T;
const esc = (s: string) => s.replace(/[&<>"]/g, c => `&#${c.charCodeAt(0)};`);
const sgd = (n: number) => `S$${Math.round(n).toLocaleString("en-SG")}`;
const when = (d: Date | null) => d
  ? d.toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "UTC" })
  : "-";
const day = (iso: string) => new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });

const FILES = ["demand_clean.csv", "data_quality_log.csv"];

// Local server serves data/; the public (GitHub Pages) copy has none, so the viewer picks the files.
async function load(file: string) {
  const res = await fetch(`data/${file}`);
  if (!res.ok) throw new Error(`${file} not found`);
  return parseCsv(await res.text());
}

// ---- Tabs (Tableau's two dashboard pages)
function show(page: string) {
  document.querySelectorAll<HTMLButtonElement>("nav button").forEach(b => b.setAttribute("aria-selected", String(b.dataset.page === page)));
  document.querySelectorAll<HTMLElement>("[role=tabpanel]").forEach(s => (s.hidden = s.id !== page));
}
const fromHash = () => show(location.hash === "#trend" ? "trend" : "plan");
document.querySelectorAll<HTMLButtonElement>("nav button").forEach(b =>
  b.addEventListener("click", () => (location.hash = b.dataset.page!)));
addEventListener("hashchange", fromHash);

// ---- Page 1: KPIs, site x resource grid, what-if controls
function renderPlan(rows: Row[]) {
  const form = $<HTMLFormElement>("#controls");
  const pct = (name: string) => Number((form.elements.namedItem(name) as HTMLInputElement).value) / 100;
  form.querySelectorAll("output").forEach(o => {
    const v = Number((form.elements.namedItem(o.htmlFor[0]!) as HTMLInputElement).value);
    o.value = `${v > 0 ? "+" : ""}${v}%`;
  });

  const p = plan(rows, {
    demand: pct("demand"), buffer: pct("buffer"),
    avail: Object.fromEntries(ORDER.map(c => [c, pct(c)])),
    moveTeams: (form.elements.namedItem("move") as HTMLInputElement).checked,
  });

  $("#kpis").innerHTML = p.resources.map(r => `
    <div class="kpi"><span class="muted">${esc(r.name)}</span><strong>${r.acts}</strong>
      <span class="muted" title="Unit: ${esc(r.unit)}">${sgd(r.cost)}</span></div>`).join("") + `
    <div class="kpi total"><span class="muted">Total 72h cost</span><strong>${sgd(p.total)}</strong></div>
    <div class="kpi"><span class="muted">Earliest trigger</span><strong>${when(p.earliest)}</strong></div>`;

  const sites = [...new Set(p.sites.map(s => s.site))].sort();
  const names = Object.fromEntries(p.resources.map(r => [r.code, r.name]));
  $("#grid").innerHTML = `
    <thead><tr><th>Site</th>${ORDER.map(c => `<th>${esc(names[c]!)}</th>`).join("")}</tr></thead>
    <tbody>${sites.map(site => `<tr><th scope="row">${esc(site)}</th>${ORDER.map(code => {
      const s = p.sites.find(x => x.site === site && x.code === code)!;
      const flag = s.notes.length ? `<abbr class="flag" title="${esc(s.notes.join("\n"))}">DQ</abbr>` : "";
      return `<td><div class="cell${s.acts ? "" : " none"}" style="--s:${s.peakShort.toFixed(3)}"
          title="Peak shortfall ${Math.round(s.peakShort * 100)}%">
        <strong>${s.acts || "None"}${flag}</strong>
        ${s.acts ? `<span>${sgd(s.cost)}</span><span class="muted">by ${when(s.activateBy)}</span>` : `<span class="muted">No gap</span>`}
      </div></td>`;
    }).join("")}</tr>`).join("")}</tbody>`;
}

// ---- Page 2: required vs available per site (small multiples), data-quality log
function renderTrend(rows: Row[], code: string) {
  const rs = rows.filter(r => r.resource_code === code);
  const dates = [...new Set(rs.map(r => r.record_date))].sort();
  const sites = [...new Set(rs.map(r => r.site))].sort();
  const top = Math.max(...rs.flatMap(r => [r.required_units, r.available_units])) * 1.1;
  const W = 300, H = 160, L = 28, B = 20;
  const x = (d: string) => L + (dates.indexOf(d) / (dates.length - 1)) * (W - L - 8);
  const y = (v: number) => H - B - (v / top) * (H - B - 8);
  const hz = dates.filter(d => rs.some(r => r.record_date === d && r.is_horizon === 1));
  const step = (W - L - 8) / (dates.length - 1);

  $("#charts").innerHTML = sites.map(site => {
    const s = rs.filter(r => r.site === site).sort((a, b) => a.record_date.localeCompare(b.record_date));
    const line = (k: "required_units" | "available_units") => s.map((r, i) => `${i ? "L" : "M"}${x(r.record_date)},${y(r[k])}`).join("");
    const marks = s.filter(r => r.dq_flag).map(r =>
      `<circle cx="${x(r.record_date)}" cy="${y(r.available_units)}" r="4" fill="var(--bg)" stroke="var(--accent)" stroke-width="1.5"><title>${esc(r.dq_flag)}</title></circle>`).join("");
    return `<figure class="chart" style="margin:0"><h3>${esc(site)}</h3>
      <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(site)} required and available">
        ${hz.length ? `<rect x="${x(hz[0]!) - step / 2}" y="0" width="${step * hz.length}" height="${H - B}" fill="var(--soft)" stroke="var(--line)"/>` : ""}
        <line x1="${L}" x2="${W - 8}" y1="${H - B}" y2="${H - B}" stroke="var(--line)"/>
        <text x="${L - 6}" y="${y(0) + 3}" text-anchor="end">0</text>
        <text x="${L - 6}" y="${y(Math.round(top / 1.1)) + 3}" text-anchor="end">${Math.round(top / 1.1)}</text>
        ${[dates[0]!, dates.at(-1)!].map((d, i) => `<text x="${x(d)}" y="${H - 4}" text-anchor="${i ? "end" : "start"}">${day(d)}</text>`).join("")}
        <path d="${line("required_units")}" fill="none" stroke="var(--fg)" stroke-width="2"/>
        <path d="${line("available_units")}" fill="none" stroke="var(--accent)" stroke-width="2" stroke-dasharray="5 4"/>
        ${marks}
      </svg></figure>`;
  }).join("");
}

function renderDq(log: Record<string, string>[]) {
  const cols = ["record_date", "site", "resource_code", "issue", "action"];
  const head = ["Date", "Site", "Resource", "Issue", "Action"];
  $("#dq").innerHTML = log.length
    ? `<thead><tr>${head.map(h => `<th>${h}</th>`).join("")}</tr></thead>
       <tbody>${log.map(r => `<tr>${cols.map(c => `<td>${esc(c === "record_date" ? day(r[c]!) : r[c]!)}</td>`).join("")}</tr>`).join("")}</tbody>`
    : `<tbody><tr><td class="muted">No data-quality notes for this extract.</td></tr></tbody>`;
}

// ---- Boot
function start(demand: Record<string, string>[], log: Record<string, string>[]) {
  const rows = toRows(demand);
  $("#title").textContent = `72h activation plan: data as of ${day(rows[0]!.as_of_date)}`;

  const form = $<HTMLFormElement>("#controls");
  form.addEventListener("input", () => renderPlan(rows));
  form.addEventListener("reset", () => setTimeout(() => renderPlan(rows)));
  renderPlan(rows);

  const select = $<HTMLSelectElement>("#resource");
  select.innerHTML = ORDER.map(c => `<option value="${c}">${esc(rows.find(r => r.resource_code === c)!.resource_name)}</option>`).join("");
  select.addEventListener("change", () => renderTrend(rows, select.value));
  renderTrend(rows, select.value);
  renderDq(log);

  $("#status").hidden = true;
  $("#pick").hidden = true;
  fromHash();
}

function fail(msg: string) {
  const s = $("#status");
  s.classList.add("error");
  s.textContent = msg;
}

try {
  const [demand, log] = await Promise.all(FILES.map(load));
  start(demand!, log!);
} catch {
  $("#status").textContent = `Choose ${FILES.join(" and ")}. They stay in this browser: nothing is uploaded.`;
  $("#pick").hidden = false;
  $<HTMLInputElement>("#pick input").addEventListener("change", async e => {
    const files = [...(e.target as HTMLInputElement).files!];
    const byName = FILES.map(n => files.find(f => f.name === n));
    if (byName.some(f => !f)) return fail(`Pick both files at once: ${FILES.join(" and ")}.`);
    try {
      const [demand, log] = await Promise.all(byName.map(async f => parseCsv(await f!.text())));
      start(demand!, log!);
    } catch (err) {
      fail(`Could not read the files. ${(err as Error).message}`);
    }
  });
}
