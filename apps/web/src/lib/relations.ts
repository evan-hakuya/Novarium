import type { PeopleCounts } from "@/api/people";
import type { Person } from "@/lib/people";

type Near = NonNullable<PeopleCounts["near"]>;

/** 参与画图的人数；小圈子总按这些人来分，手机上少画几个也不换颜色。 */
export const RELATED = 20;
/** 同段少于 3 次多半是碰巧。 */
const MIN_SHARED = 3;
/** 小圈子的颜色数，见 index.css 的 --relation-1 起。 */
const COLORS = 5;

/** 一对角色，a 出现得比 b 多。a、b 是在名单里的位置。 */
export interface Relation {
  a: number;
  b: number;
  /** 同在几段里。 */
  shared: number;
  /** 紧密程度：同段数除以两人各自段数的几何平均，出现多的人不会和谁都最紧密。 */
  closeness: number;
  /** 第一次同段与同段最多的章节。 */
  first: number;
  peak: number;
  peakShared: number;
}

/** 名单里这几个人在前 end 章里的关系，最紧密的在前。没数过的人跳过。 */
export function relate(people: Person[], { people: keys, rows }: Near, end: number): Relation[] {
  const index = new Map(keys.map((key, i) => [key.split("\n")[0]!, i]));
  const sum = (row: number[] = []) => {
    let [total, first, peak, most] = [0, -1, -1, 0];
    for (let i = 0; i < row.length && row[i]! < end; i += 2) {
      total += row[i + 1]!;
      if (first < 0) first = row[i]!;
      if (row[i + 1]! > most) [peak, most] = [row[i]!, row[i + 1]!];
    }
    return { total, first, peak, most };
  };
  const found: Relation[] = [];
  people.forEach((p, a) =>
    people.slice(a + 1).forEach((q, k) => {
      const [i, j] = [index.get(p.main), index.get(q.main)];
      if (i === undefined || j === undefined) return;
      const { total, first, peak, most } = sum(rows[i < j ? `${i} ${j}` : `${j} ${i}`]);
      if (total < MIN_SHARED) return;
      const closeness = total / Math.sqrt(sum(rows[i]).total * sum(rows[j]).total);
      found.push({ a, b: a + 1 + k, shared: total, closeness, first, peak, peakShared: most });
    }),
  );
  return found.sort((x, y) => y.closeness - x.closeness);
}

export const involves = (r: Relation, i: number) => r.a === i || r.b === i;

/** 每人只画最紧密的两条，不然出现最多的人和谁都连着，看不出谁和谁常在一起。relations 按紧密程度排好。 */
export function strongest(relations: Relation[], shown: number[]): Relation[] {
  return [...new Set(shown.flatMap((i) => relations.filter((r) => involves(r, i)).slice(0, 2)))];
}

/**
 * 每个人的颜色编号。0 是出现最多的人（第 0 个）：他和谁都有联系，不参与分圈。
 * 其他人从每人一组开始，每次合并最能提高模块度的两组；圈子按人数从多到少编号，没有进圈子的用最后一种颜色。
 */
export function circles(count: number, relations: Relation[]): number[] {
  const weight = new Map<string, number>();
  const degree = new Array<number>(count).fill(0);
  let all = 0;
  for (const { a, b, closeness } of relations) {
    if (a === 0) continue;
    weight.set(`${a} ${b}`, closeness);
    degree[a]! += closeness;
    degree[b]! += closeness;
    all += closeness;
  }
  let groups = Array.from({ length: Math.max(0, count - 1) }, (_, i) => [i + 1]);
  const between = (x: number[], y: number[]) => x.reduce((sum, i) => sum + y.reduce((s, j) => s + (weight.get(i < j ? `${i} ${j}` : `${j} ${i}`) ?? 0), 0), 0);
  const total = (x: number[]) => x.reduce((sum, i) => sum + degree[i]!, 0);
  while (all > 0) {
    let best = 1e-9;
    let pair: [number[], number[]] | null = null;
    for (const [k, x] of groups.entries()) {
      for (const y of groups.slice(k + 1)) {
        const gain = between(x, y) / all - (total(x) * total(y)) / (2 * all * all);
        if (gain > best) [best, pair] = [gain, [x, y]];
      }
    }
    if (!pair) break;
    const [x, y] = pair;
    groups = [...groups.filter((g) => g !== x && g !== y), [...x, ...y]];
  }
  const color = new Array<number>(count).fill(COLORS);
  if (count > 0) color[0] = 0;
  groups
    .filter((g) => g.length > 1)
    .sort((x, y) => y.length - x.length)
    .forEach((g, k) => g.forEach((i) => (color[i] = Math.min(k + 1, COLORS))));
  return color;
}

export interface Point {
  x: number;
  y: number;
}

/** 力导向布局，还没有放进画框。没有随机数，同一本书每次画出来都一样。同色的人互相靠拢。 */
export function spread(shown: number[], edges: Relation[], color: number[]): Map<number, Point> {
  const at = new Map(shown.map((i, k) => [i, { x: Math.sqrt(k + 0.5) * Math.cos(k * 2.39996), y: Math.sqrt(k + 0.5) * Math.sin(k * 2.39996) }]));
  const max = Math.max(...edges.map((e) => e.closeness), 0.01);
  const groups = [...new Set(shown.map((i) => color[i]!))].filter((c) => c > 0).map((c) => shown.filter((i) => color[i] === c));
  const STEPS = 600;
  for (let step = 0; step < STEPS; step++) {
    const move = new Map([...at].map(([i, p]) => [i, { x: -p.x * 0.12, y: -p.y * 0.12 }]));
    const pull = (i: number, j: number, force: (d: number) => number) => {
      const [p, q, m, n] = [at.get(i)!, at.get(j)!, move.get(i)!, move.get(j)!];
      const [dx, dy] = [q.x - p.x || 0.01, q.y - p.y || 0.01];
      const d = Math.hypot(dx, dy);
      const f = force(d) / d;
      m.x += dx * f;
      m.y += dy * f;
      n.x -= dx * f;
      n.y -= dy * f;
    };
    shown.forEach((i, k) => shown.slice(k + 1).forEach((j) => pull(i, j, (d) => -1.6 / d)));
    for (const e of edges) pull(e.a, e.b, (d) => d * d * (0.12 + (0.5 * e.closeness) / max));
    for (const group of groups) {
      const mean = (axis: "x" | "y") => group.reduce((sum, i) => sum + at.get(i)![axis], 0) / group.length;
      const [x, y] = [mean("x"), mean("y")];
      for (const i of group) {
        move.get(i)!.x += (x - at.get(i)!.x) * 0.9;
        move.get(i)!.y += (y - at.get(i)!.y) * 0.9;
      }
    }
    const heat = 0.5 * (1 - step / STEPS) + 0.005;
    for (const [i, p] of at) {
      const m = move.get(i)!;
      const d = Math.hypot(m.x, m.y) || 1;
      const f = Math.min(d, heat) / d;
      p.x += m.x * f;
      p.y += m.y * f;
    }
  }
  return at;
}

/** 圆点（带名字）占的大小：圆心到上边 top，到下边 bottom，半宽 half。 */
export interface Box {
  top: number;
  bottom: number;
  half: number;
}

/** 把布局放进 width × height 的画框，再把重叠的推开。 */
export function fit(points: Map<number, Point>, box: (i: number) => Box, width: number, height: number): Map<number, Point> {
  const ids = [...points.keys()];
  const all = [...points.values()];
  const scale = (axis: "x" | "y", from: number, to: number) => {
    const values = all.map((p) => p[axis]);
    const [min, max] = [Math.min(...values), Math.max(...values)];
    return (v: number) => (max === min ? (from + to) / 2 : from + ((v - min) / (max - min)) * (to - from));
  };
  const [x, y] = [scale("x", 56, width - 56), scale("y", 30, height - 48)];
  const at = new Map(ids.map((i) => [i, { x: x(points.get(i)!.x), y: y(points.get(i)!.y) }]));
  for (let pass = 0; pass < 500; pass++) {
    let moved = false;
    ids.forEach((i, k) =>
      ids.slice(k + 1).forEach((j) => {
        const [p, q, b, c] = [at.get(i)!, at.get(j)!, box(i), box(j)];
        const ox = b.half + c.half + 4 - Math.abs(p.x - q.x);
        const oy = (p.y <= q.y ? b.bottom + c.top : c.bottom + b.top) + 2 - Math.abs(p.y - q.y);
        if (ox <= 0.01 || oy <= 0.01) return;
        moved = true;
        const [axis, by] = ox < oy ? (["x", ox / 2] as const) : (["y", oy / 2] as const);
        const sign = p[axis] <= q[axis] ? -1 : 1;
        p[axis] += sign * by;
        q[axis] -= sign * by;
      }),
    );
    for (const [i, p] of at) {
      const { top, bottom, half } = box(i);
      p.x = Math.min(width - half - 4, Math.max(half + 4, p.x));
      p.y = Math.min(height - bottom - 4, Math.max(top + 4, p.y));
    }
    if (!moved) break;
  }
  return at;
}
