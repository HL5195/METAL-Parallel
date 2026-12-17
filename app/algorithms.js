/*
 * Description: Plain, from-scratch maze-solving algorithms (BFS, DFS,
 * Dijkstra, A*). Pure functions over a graph adjacency list -- no DOM, no
 * dependency on anything else in this app. Runs inside a Web Worker (see
 * worker.js) so each panel's computation is genuine, separate-thread
 * parallelism, not just concurrent animation.
 *
 * Every algorithm returns the same shape:
 *   { order: [{ vertex, from, cost }, ...], path: [vertex, ...], found: bool }
 * `order` is the sequence of vertices in the order they were FINALIZED
 * (settled), used by the main thread to animate discovery; `path` is the
 * start->end route once found (empty if not found).
 *
 * Referenced METAL: No -- plain from-scratch implementation.
 *
 * Author: Howard Li
 */

// Every algorithm below builds a `parent` map as it explores: parent.get(v)
// = "which vertex did we step from to first reach v?" That's enough breadcrumbs
// to rebuild the whole route afterward -- walk backwards from end to start,
// one parent at a time, then reverse it. That's all this function does.
function reconstructPath(parent, start, end) {
  if (!parent.has(end) && end !== start) return []; // end was never reached
  const path = [end];
  let cur = end;
  while (cur !== start) {
    const p = parent.get(cur);
    if (p === undefined) return [];
    path.push(p);
    cur = p;
  }
  return path.reverse();
}

// Breadth-first search: explores in expanding "rings" one move away at a
// time, so the first time it reaches `end` is guaranteed to be the shortest
// path by number of moves.
function bfs(graph, start, end) {
  const { adjacency } = graph;
  const visited = new Set([start]);
  const parent = new Map();
  const order = [];
  const queue = [start]; // FIFO: process in the order discovered
  let qi = 0;
  while (qi < queue.length) {
    const v = queue[qi++];
    order.push({ vertex: v, from: parent.has(v) ? parent.get(v) : -1, cost: order.length ? order[order.length - 1].cost + 1 : 0 });
    if (v === end) break;
    for (const { to } of adjacency[v]) {
      if (!visited.has(to)) {
        visited.add(to);
        parent.set(to, v);
        queue.push(to);
      }
    }
  }
  const found = visited.has(end);
  return { order, path: found ? reconstructPath(parent, start, end) : [], found };
}

// Depth-first search: dives down one branch as far as it goes before
// backtracking, so it finds *a* path to `end`, not necessarily the shortest.
function dfs(graph, start, end) {
  const { adjacency } = graph;
  const visited = new Set([start]);
  const parent = new Map();
  const order = [];
  const stack = [start]; // LIFO: always process the most recently discovered vertex
  while (stack.length > 0) {
    const v = stack.pop();
    order.push({ vertex: v, from: parent.has(v) ? parent.get(v) : -1, cost: order.length });
    if (v === end) break;
    for (const { to } of adjacency[v]) {
      if (!visited.has(to)) {
        visited.add(to);
        parent.set(to, v);
        stack.push(to);
      }
    }
  }
  const found = visited.has(end);
  return { order, path: found ? reconstructPath(parent, start, end) : [], found };
}

// Binary min-heap. `less(a, b)` says whether a should come out before b.
// Lets Dijkstra and A* pick the next vertex in O(log n) instead of scanning
// every known vertex on every step.
class MinHeap {
  constructor(less) { this.items = []; this.less = less; }
  get size() { return this.items.length; }
  push(x) {
    const a = this.items;
    a.push(x);
    let i = a.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (!this.less(a[i], a[p])) break;
      [a[i], a[p]] = [a[p], a[i]];
      i = p;
    }
  }
  pop() {
    const a = this.items;
    const top = a[0];
    const last = a.pop();
    if (a.length > 0) {
      a[0] = last;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1;
        const r = l + 1;
        let m = i;
        if (l < a.length && this.less(a[l], a[m])) m = l;
        if (r < a.length && this.less(a[r], a[m])) m = r;
        if (m === i) break;
        [a[i], a[m]] = [a[m], a[i]];
        i = m;
      }
    }
    return top;
  }
}

// Heap entries are { key, seq, v, g }. `key` is the priority (cost for
// Dijkstra, f = g + h for A*). `seq` is the index at which the vertex was
// first discovered, so ties on `key` come out in the same order the old
// Map-scan version picked them -- the visiting order is unchanged.
const byKeyThenSeq = (x, y) => x.key < y.key || (x.key === y.key && x.seq < y.seq);

// Dijkstra's algorithm: always settles the closest not-yet-settled vertex
// next, which guarantees shortest total weighted cost. Uses a heap with lazy
// deletion: when a cheaper route to a vertex is found we push a fresh entry
// and leave the old one behind; stale entries are skipped when they pop out.
function dijkstra(graph, start, end) {
  const { adjacency } = graph;
  const dist = new Map([[start, 0]]); // best cost found SO FAR to reach each vertex -- may still shrink
  const seq = new Map([[start, 0]]); // first-discovery index of each vertex (tie-breaker)
  const parent = new Map();
  const settled = new Set(); // vertices whose cheapest cost is now LOCKED IN, guaranteed to never shrink again
  const order = [];
  const heap = new MinHeap(byKeyThenSeq);
  heap.push({ key: 0, seq: 0, v: start, g: 0 });

  while (heap.size > 0) {
    const { v: u, g: best } = heap.pop();
    if (settled.has(u) || best !== dist.get(u)) continue; // stale: a cheaper entry for u exists
    settled.add(u);
    order.push({ vertex: u, from: parent.has(u) ? parent.get(u) : -1, cost: best });
    if (u === end) break;
    for (const { to, weight } of adjacency[u]) {
      const nd = best + weight;
      if (!dist.has(to) || nd < dist.get(to)) {
        if (!dist.has(to)) seq.set(to, seq.size);
        dist.set(to, nd); // found a cheaper way to reach `to`
        parent.set(to, u);
        heap.push({ key: nd, seq: seq.get(to), v: to, g: nd });
      }
    }
  }

  const found = settled.has(end);
  return { order, path: found ? reconstructPath(parent, start, end) : [], found };
}

// A*: same structure as Dijkstra, but priority = cost-so-far + heuristic
// instead of cost-so-far alone, so it favors vertices that also look close
// to the goal. Both heuristics below are admissible here (cardinal moves
// cost 1): they never overestimate the true remaining cost, so the result
// is still optimal. `manhattan` picks the heuristic: false = straight-line
// (Euclidean) distance, true = Manhattan distance (|dr| + |dc|).
function astarWith(graph, start, end, manhattan) {
  const { adjacency, vertexRowCol } = graph;
  const endRC = vertexRowCol(end);
  // h(v) = estimated distance from v to the goal, ignoring walls entirely.
  // Think of it as a rough compass pointing toward the exit: it's not the
  // real walking distance, but it's never an overestimate, so using it to
  // prioritize which cell to check next can only help, never trick the
  // algorithm into missing the truly shortest route. Manhattan is the
  // tighter of the two on a 4-way grid, so it usually expands fewer cells.
  const h = (v) => {
    const rc = vertexRowCol(v);
    const dr = rc.row - endRC.row;
    const dc = rc.col - endRC.col;
    return manhattan ? Math.abs(dr) + Math.abs(dc) : Math.hypot(dr, dc);
  };

  const gScore = new Map([[start, 0]]); // cost-so-far from start
  const seq = new Map([[start, 0]]); // first-discovery index of each vertex (tie-breaker)
  const parent = new Map();
  const settled = new Set();
  const order = [];
  // Min-heap on f = g + h, with lazy deletion (see dijkstra above).
  const heap = new MinHeap(byKeyThenSeq);
  heap.push({ key: h(start), seq: 0, v: start, g: 0 });

  while (heap.size > 0) {
    // pop the unsettled vertex with the smallest f = g + h
    const { v: u, g } = heap.pop();
    if (settled.has(u) || g !== gScore.get(u)) continue; // stale: a cheaper entry for u exists
    settled.add(u);
    order.push({ vertex: u, from: parent.has(u) ? parent.get(u) : -1, cost: g });
    if (u === end) break;
    for (const { to, weight } of adjacency[u]) {
      const ng = g + weight;
      if (!gScore.has(to) || ng < gScore.get(to)) {
        if (!gScore.has(to)) seq.set(to, seq.size);
        gScore.set(to, ng); // found a cheaper way to reach `to`
        parent.set(to, u);
        heap.push({ key: ng + h(to), seq: seq.get(to), v: to, g: ng });
      }
    }
  }

  const found = settled.has(end);
  return { order, path: found ? reconstructPath(parent, start, end) : [], found };
}

function astar(graph, start, end) {
  return astarWith(graph, start, end, false); // Euclidean heuristic
}

function astarManhattan(graph, start, end) {
  return astarWith(graph, start, end, true); // Manhattan heuristic
}

// Looked up by name in worker.js so the Worker can dispatch on the
// `algorithm` string it receives from the main thread.
const ALGORITHMS = { bfs, dfs, dijkstra, astar, 'astar-manhattan': astarManhattan };
