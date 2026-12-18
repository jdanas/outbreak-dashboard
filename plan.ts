// What-if maths for the local dashboard. Mirrors the Tableau calculated fields in
// dashboard/calculations.md, so the base case must match the check table there.

export type Row = {
  record_date: string; site: string; resource_code: string; resource_name: string;
  activation_unit: string; required_units: number; available_units: number;
  unit_capacity: number; lead_time_hours: number; cost_sgd: number;
  cost_per_unit_day: number; sizing: string; can_pool: number; is_horizon: number;
  dq_flag: string; is_imputed: number; is_suspect: number; as_of_date: string;
};

export type Params = {
  demand: number;                  // -0.3 .. 0.3
  buffer: number;                  // 0 .. 0.2
  avail: Record<string, number>;   // per resource_code, -0.3 .. 0.3
  moveTeams: boolean;
};

export const ORDER = ["BED", "NUR", "MOB", "PPE"];

const NUMERIC = ["required_units", "available_units", "unit_capacity", "lead_time_hours", "cost_sgd",
  "cost_per_unit_day", "can_pool", "is_horizon", "is_imputed", "is_suspect"];

// Quote-aware CSV parser (pandas quotes fields that contain commas).
export function parseCsv(text: string): Record<string, string>[] {
  const rows: string[][] = [];
  let row: string[] = [], f = "", q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c !== '"') f += c;
      else if (text[i + 1] === '"') { f += '"'; i++; }
      else q = false;
    } else if (c === '"') q = true;
    else if (c === ",") { row.push(f); f = ""; }
    else if (c === "\n") { row.push(f); rows.push(row); row = []; f = ""; }
    else if (c !== "\r") f += c;
  }
  if (f || row.length) { row.push(f); rows.push(row); }
  const [head = [], ...body] = rows;
  return body.map(r => Object.fromEntries(head.map((h, i) => [h, r[i] ?? ""])));
}

export const toRows = (recs: Record<string, string>[]): Row[] =>
  recs.map(r => ({ ...r, ...Object.fromEntries(NUMERIC.map(k => [k, Number(r[k])])) }) as unknown as Row);

// CEILING(ROUND(x, 6)): stops 2.0000001 rounding up to 3
const ceil6 = (x: number) => Math.ceil(Math.round(x * 1e6) / 1e6);
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

export function plan(rows: Row[], p: Params) {
  const h = rows.filter(r => r.is_horizon === 1).map(r => {
    const req = r.required_units * (1 + p.demand) * (1 + p.buffer);
    const gap = Math.max(0, req - r.available_units * (1 + (p.avail[r.resource_code] ?? 0)));
    return { ...r, req, gap, acts: ceil6(gap / r.unit_capacity) };
  });

  const sites = [...Map.groupBy(h, r => `${r.site}|${r.resource_code}`).values()].map(g => {
    const f = g[0]!;
    const total = f.sizing === "total_72h";
    const acts = total ? ceil6(sum(g.map(r => r.gap)) / f.unit_capacity) : Math.max(...g.map(r => r.acts));
    const cost = total ? acts * f.cost_sgd : sum(g.map(r => r.acts * f.cost_per_unit_day));
    const firstGap = g.filter(r => r.gap > 0).map(r => r.record_date).sort()[0];
    return {
      site: f.site, code: f.resource_code, acts, cost,
      activateBy: firstGap ? new Date(Date.parse(`${firstGap}T00:00:00Z`) - f.lead_time_hours * 3.6e6) : null,
      peakShort: Math.max(0, ...g.filter(r => r.req > 0).map(r => r.gap / r.req)),
      notes: g.filter(r => r.dq_flag).map(r => `${r.record_date}: ${r.dq_flag}`),
    };
  });

  const resources = ORDER.map(code => {
    const rs = h.filter(r => r.resource_code === code);
    const f = rs[0]!;
    if (p.moveTeams && f.can_pool === 1) {
      const days = [...Map.groupBy(rs, r => r.record_date).values()]
        .map(d => ceil6(sum(d.map(r => r.gap)) / f.unit_capacity));
      return { code, name: f.resource_name, unit: f.activation_unit,
        acts: Math.max(...days), cost: sum(days) * f.cost_per_unit_day };
    }
    const ss = sites.filter(s => s.code === code);
    return { code, name: f.resource_name, unit: f.activation_unit,
      acts: sum(ss.map(s => s.acts)), cost: sum(ss.map(s => s.cost)) };
  });

  const triggers = sites.flatMap(s => (s.activateBy ? [s.activateBy.getTime()] : []));
  return {
    sites, resources,
    total: sum(resources.map(r => r.cost)),
    earliest: triggers.length ? new Date(Math.min(...triggers)) : null,
  };
}
