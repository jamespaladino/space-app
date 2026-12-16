// Squarified treemap layout: splits a rectangle into areas proportional to
// `values` (largest first), keeping each one as close to square as it can.

const worst = (row, sum, side) => {
  const thick = sum / side;
  let bad = 0;
  for (const v of row) bad = Math.max(bad, thick / (v / thick), v / thick / thick);
  return bad;
};

/** @returns {Array<{x: number, y: number, w: number, h: number}>} one rectangle per value */
export function treemap(values, x, y, w, h) {
  const total = values.reduce((s, v) => s + v, 0);
  if (!(total > 0) || w <= 0 || h <= 0) return values.map(() => ({ x, y, w: 0, h: 0 }));
  const areas = values.map((v) => (v / total) * w * h);
  const out = [];
  let i = 0;
  while (i < areas.length) {
    const side = Math.min(w, h);
    const row = [areas[i]];
    let sum = areas[i];
    let next = i + 1;
    while (next < areas.length && side > 0) {
      const v = areas[next];
      if (v > 0 && worst([...row, v], sum + v, side) > worst(row, sum, side)) break;
      row.push(v);
      sum += v;
      next++;
    }
    const thick = side > 0 ? sum / side : 0;
    let at = 0;
    for (const v of row) {
      const length = thick > 0 ? v / thick : 0;
      out.push(w >= h ? { x, y: y + at, w: thick, h: length } : { x: x + at, y, w: length, h: thick });
      at += length;
    }
    if (w >= h) {
      x += thick;
      w = Math.max(0, w - thick);
    } else {
      y += thick;
      h = Math.max(0, h - thick);
    }
    i = next;
  }
  return out;
}
