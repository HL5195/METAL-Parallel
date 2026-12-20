# METAL Parallel Maze Visualizer

*Content finalized. Still needs the formatting pass (1.5 spacing, 12pt Times, margins)
when this is transferred into the submission document.*

**Title:** *Parallel Visualization of Maze-Solving Algorithms: A From-Scratch
Alternative to METAL/HDX Reuse*
**Authors:** Howard Li, Hayden

---

## Abstract

This project is a browser-based tool that runs several maze-solving algorithms side by
side, each in its own panel, so a viewer can watch and compare them directly. The original
plan was to build it on top of METAL's HighwayDataExaminer (HDX), an existing
algorithm-visualization engine, but HDX's single-visualization design made running several
independent algorithms at once impractical, so the maze parsing, graph search, and
visualization were written from scratch instead. Each algorithm runs in its own Web
Worker, a real OS thread, which is the project's first layer of parallelism. Hayden built a
generator that produces batches of randomized mazes of different sizes, which adds a second
layer: comparing Block, Interweave, and Bag of Tasks scheduling policies for handing that batch
of mazes out to a fixed pool of workers. The software is complete and tested. Measurements
on both layers back up the project's hypotheses: Web Worker parallelism pays off only once
per-algorithm work is large enough to outweigh thread and message-passing overhead
(roughly a 3x speedup at 8 workers on a slow, expensive maze, but a net loss on small
ones), and Bag of Tasks scheduling is the only one of the three policies that stays
balanced as the worker pool grows, where Block partitioning's fixed chunking left an
entire worker idle in one tested configuration.

## 1. Introduction

Visualizing how different search algorithms explore a graph is a common way to teach them,
and a maze is a simple, visual graph: easy to draw, easy to understand, and still rich
enough to show real differences between BFS, DFS, Dijkstra, and A*. This project is a small
web app that runs all four of those algorithms on a maze at once, each in its own panel, so
the differences are visible side by side instead of described in the abstract.

Beyond the visualization itself, the project is also about parallel programming in two
distinct ways. First, each algorithm runs in its own Web Worker, a real browser thread, so
the panels genuinely compute in parallel rather than taking turns on one thread. Second,
once a batch of many mazes exists, built by Hayden's generator, a second question appears:
how should that batch be distributed across a fixed pool of worker threads? This is a
direct application of the scheduling policies covered in class: Block partitioning, Interweave
partitioning, and Bag of Tasks.

The rest of this paper covers: why the project moved away from the original plan to build
on METAL's HDX (Section 2); the software's design and current status (Section 3); the
methodology and measured results for both layers of parallelism (Section 4); the
TMG-conversion work that was built but not used in the running app (Section 5); and what
was learned, plus remaining work (Section 6).

## 2. Background

### 2.1 METAL and HDX

METAL is a project built around TravelMapping's highway-route data, and HighwayDataExaminer
(HDX) is its browser-based engine for visualizing graph algorithms over that data, step by
step, for teaching. The original plan was to reuse HDX directly: convert mazes into TMG,
the graph format TravelMapping tools use, and run HDX's own algorithm code on them instead
of writing new algorithm code.

Reading HDX's actual source code showed this was possible but not well suited to this
project's goal. `hdxav-travspan.js` already implements BFS, DFS, RFS, Dijkstra, and Prim's
algorithm on a shared engine, but HDX is built around global, singleton state: one
visualization, one graph, running at a time. This project's actual point, running several
independent algorithms side by side so they can be compared directly, meant fighting that
design instead of using it. HDX also has no A* implementation at all, so that would have
needed to be written from scratch regardless of whether the rest was reused.

The project switched to a from-scratch build instead: plain JavaScript graph-search
functions, no dependencies, each easy to run independently per panel. This traded reusing
an existing tool for a small, fully understood codebase actually suited to running several
algorithms in parallel. The TMG-conversion work (`converter/`) stayed in the repository as
a record of that investigation, and because it became a tested, working piece on its own
(Section 5), even though it is not wired into the running app.

### 2.2 Web Workers

A Web Worker is a browser API for running JavaScript on a separate OS thread from the
page's main thread. A worker starts with its own isolated memory: no shared objects, no
access to the page's DOM, nothing implicitly visible between it and the main thread. The
only way a worker and the main thread exchange data is by explicitly passing messages
(`postMessage`/`onmessage`), and the browser copies that message's contents rather than
sharing the underlying memory (the "structured clone" model), so two threads can never end
up holding a reference to the same mutable object. This rules out the kind of shared-memory
race condition a lock would normally guard against, but not races in general: the order
messages arrive in is still not guaranteed, which is exactly the source of the race
condition in Section 4.3. A page can start any number of workers at once, each a genuine OS
thread the browser schedules independently, which is what makes a Worker pool (Section 3.6)
an actual parallel worker pool and not just an API that looks like one.

## 3. Software Design and Implementation Status

### 3.1 Overview

The project is a browser-based maze visualizer that runs several pathfinding algorithms
side by side, each in its own animated panel, so they can be compared directly. A user
loads one or more mazes as plain text, assigns each panel an algorithm (BFS, DFS,
Dijkstra, or A*), and watches them all run at once, with live stats per panel: path length,
cells visited, and time. It is a small, dependency-free static web page: no build step, no
npm packages, no framework. It is served by a 31-line Node script (`app/serve.js`) using
only the built-in `http` and `fs` modules.

Hayden joined the project partway through to build a generator that produces a batch of
randomized mazes of different sizes. Howard builds and maintains the visualizer itself. To
make Hayden's generated mazes easier to load, the maze parser was loosened: a maze with no
explicit start or end marker now defaults to the top-left and bottom-right cells, and a
space counts as open space the same way the dedicated open character does. Hayden's
generator also produces a single file holding an entire batch of mazes at once (a "bag of
mazes"), so a second loader reads that format directly and splits it back into individual
mazes, alongside the existing option to load several separate maze files.

### 3.2 Maze generation

Hayden's generator is a separate C program (`maze-generator.c` for one maze,
`maze-bag.c` for a whole bag at once), built and run independently of the browser app; its
output is the plain-text maze files the app consumes. Both carve a maze with a randomized
depth-first search, a "recursive backtracker": starting from one cell, it repeatedly
shuffles the four directions and steps to the first unvisited neighbor, pushing cells onto
an explicit stack and popping back once a cell has no unvisited neighbor left, until the
stack is empty and every cell has been visited exactly once. Each cell is carved onto a
(2W+1)-by-(2H+1) character grid, the same wall-segment format `app/maze.js` parses, with
walls left standing as `#` between any two cells the carve never visited back to back. A
fixed entrance and exit are punched through the outer wall at the top-left and bottom-right
cells, which is also why the app's parser defaults an unmarked maze's start and end to those
same two corners (Section 3.1).

`maze-bag.c` additionally parallelizes the carving of each maze with POSIX threads: the
grid's rows are split into one horizontal band per thread (capped at the maze's own height,
so a thread is never left with nothing to do), and each band is carved independently by its
own randomized DFS, seeded from its own stream derived from one master seed, so a given seed
always reproduces the same bag. Because each band is carved in isolation, the bands are not
yet connected to each other; once every thread joins, a final pass picks one random column on
each band boundary and opens a passage there, stitching the bands into one connected maze.
This mirrors the app's own two-layer structure: real OS-thread parallelism, pthreads here
instead of Web Workers, used for a chunk of genuinely independent work (carving one band),
joined back into a single coherent result. The standalone single-maze generator shares the
same carving algorithm but, in its current form, only ever runs it as one band on one
thread; the banded, multi-threaded carve is specific to the bag tool.

`maze-bag.c` is the source of the batch data used in Section 4.2. It takes a maze
count, width, height, seed, and thread count as arguments, any of which can be given as `-`
to be chosen at random (count from 1-10, width and height from 5-50 cells each), which is
exactly what produces the uneven maze sizes the scheduling-policy comparison depends on.
Mazes in a bag are written to one file, each preceded by a `Maze i/N (WxH cells)` header
line, with every wall/path character doubled horizontally in the output; `app/maze.js`'s
`parseMazeBagText` undoes that doubling and splits the file back into individual mazes.

### 3.3 Maze representation

Mazes are plain `.txt` files using a wall-segment format: for an *R*-row by *C*-column
maze, the file is a (2R+1)-by-(2C+1) grid of characters. Cell centers sit at odd/odd
positions; the character between two cells marks whether the wall between them is open.
`#` is a wall, `/` is an opening, `S` and `E` mark the start and end. This format was chosen
over a plain cell-occupancy grid because it can represent walls between cells directly,
which maps cleanly onto graph edges once parsed.

`app/maze.js` parses this (`parseMazeText`) and builds the adjacency list
(`buildAdjacency`). Movement is cardinal only: up, down, left, right. Diagonal movement was
removed after it was found to let paths cut through closed corners, between two walls that
were each individually shut. Dropping diagonals entirely kept the model simple and matches
how someone would actually walk through a hand-drawn maze.

### 3.4 Algorithms

`app/algorithms.js` implements BFS, DFS, Dijkstra (a simple O(V^2) linear scan, not a heap,
since these mazes are small enough that it does not matter, and it is easier to verify by
hand), and A* with a Euclidean-distance heuristic. All four are plain functions over the
adjacency list from `maze.js`, sharing a `reconstructPath` helper that walks the parent map
back to the start.

### 3.5 Parallelism model, layer one

Each panel runs its algorithm in its own Web Worker (`app/worker.js`), a real OS thread,
not a simulated one. The main thread sends the worker the maze graph and algorithm name;
the browser copies that data into the worker's own memory, so each worker computes
independently of the main thread and of every other worker. This is the first layer of
parallelism in the project: several algorithms running at once, each animating in real time
at its own pace.

The main thread never recomputes anything. It gets back a finished trace and animates it,
at a speed proportional to how many cells that run visited. Testing found a bug here: a
fixed step-count-per-tick formula made a shorter run (DFS) animate longer than a longer one
(BFS or Dijkstra), just from rounding. Scaling the animation speed to each run's own visited
count fixed it.

### 3.6 Parallelism model, layer two

On top of one worker per algorithm, a second layer distributes a whole batch of mazes
across a fixed pool of Web Workers at once (`app/scheduler.js`), using one of three
scheduling policies, detailed in Section 4. `worker.js`'s message handler already supported
answering more than one message, so the pool reuses the same workers for every task in the
batch instead of spawning a fresh one each time. For Bag of Tasks specifically, every
worker in the pool is handed the same shared task-queue array; since
`Array.prototype.shift()` on that one shared array is how each worker claims its next task,
dynamic self-scheduling falls directly out of plain JavaScript array semantics, with no
separate locking logic needed, since JavaScript's single-threaded event loop means two
shifts never truly race.

### 3.7 User interface

`app/index.html` and `app/main.js` make up the page: upload or paste a maze, pick an
algorithm and maze per panel, pause or resume or remove a panel, a global "Run All" and
speed slider, and an "Add panel" button. Both panels and mazes are open-ended lists, not
fixed slots. Any number of mazes can be loaded and any number of panels opened, each
pointed at any maze. Re-uploading to a slot already in use replaces that maze for every
panel using it. A per-panel run counter stops a stale worker reply (from a panel that got
reset, switched mazes, or was removed mid-run) from landing on the wrong run.

A separate "Batch run" section covers layer two: loading several maze files, or one of
Hayden's bag-of-mazes files, picking a scheduling policy and worker-pool size, and running
the whole batch at once, with a per-worker breakdown of how many tasks each worker ran and
how long it stayed busy.

### 3.8 Current status

The visualizer works for everything above. It has been tested directly in a browser against
hand-verified mazes: uploading, pasting, running all four algorithms across several mazes
and panels at once, pausing and resuming, switching a panel's maze mid-run, removing a
panel mid-run, replacing a maze in place, and running a batch of mazes of mixed sizes
through all three scheduling policies. Every result matches independently computed ground
truth exactly, with no console errors. A separate, throwaway random-maze helper, written
only to generate test input before Hayden's generator (Section 3.2) existed, was removed;
it was never part of the actual scope.

With the software working, the next step is measuring parallel performance, covered below.

## 4. Parallel Programming Analysis

### 4.1 Layer one: one algorithm, one Web Worker

**What was measured.** What running each algorithm in its own Web Worker buys over running
the same algorithms one after another on the main thread, and what it costs in
thread-spin-up and message-passing overhead.

**Two conditions.**
- *Baseline:* run N algorithms one after another on the main thread, no workers, calling
  the same `algorithms.js` functions directly. Time from start to finish.
- *Parallel:* run the same N algorithms, each in its own worker (`new Worker('worker.js')`,
  the same path the app itself uses), started together. Time from first dispatch to last
  reply.

**What varied.** N (1, 2, 4, 8), round-robining through BFS, DFS, Dijkstra, and A* as N
grows past 4, and three maze sizes, to see whether message-passing overhead outweighs the
time saved on small, fast mazes:
- *Small*: 5x13 cells (65 vertices), one of Hayden's generated mazes.
- *Large*: 50x30 cells (1,500 vertices), `samples/maze.txt`.
- *Huge*: 80x80 cells (6,400 vertices), a synthetic fully-open maze built just for this
  test, specifically to make Dijkstra and A* (this project's O(V^2) implementations, not
  heap-based) expensive enough to actually need parallelism.

**Machine.** 20 logical cores (`navigator.hardwareConcurrency`), Chrome (Chromium 156) on
Windows 11.

**Method.** A console script loaded `algorithms.js` on the main thread (normally only
loaded inside workers) and ran each configuration for several trials, averaging wall time.
Five trials for the small/large mazes; two for the huge maze, since Dijkstra/A* alone take
~200ms each there and trial count was kept low to keep total run time reasonable.

**Results (mean of all trials, milliseconds).**

| Maze | N | Baseline (sequential) | Parallel (Workers) |
|---|---|---|---|
| Small (65 vertices) | 1 | 0.04 | 8.24 |
| Small | 2 | 0.08 | 7.62 |
| Small | 4 | 0.36 | 11.04 |
| Small | 8 | 0.18 | 17.80 |
| Large (1,500 vertices) | 1 | 0.16 | 7.34 |
| Large | 2 | 0.14 | 7.96 |
| Large | 4 | 4.80 | 17.48 |
| Large | 8 | 7.60 | 24.80 |
| Huge (6,400 vertices) | 1 | 0.55 | 13.40 |
| Huge | 2 | 0.60 | 16.20 |
| Huge | 4 | 405.15 | 237.80 |
| Huge | 8 | 802.25 | 259.80 |

The small and large mazes' baseline numbers are noisy and non-monotonic in N (for example,
small's N=8 baseline reads lower than its N=4) because the underlying work is a fraction of
a millisecond, close to the browser timer's own resolution; the huge maze's baseline, where
real work dominates measurement noise, scales cleanly with N instead.

**What this shows.** On the small and large mazes, every algorithm run finishes in under
~8ms on the main thread, far less than the several milliseconds a worker costs just to
spin up and copy data into. Parallel execution is slower than sequential at every N tested
on those two sizes: there simply is not enough real work per task to amortize the
overhead. The huge maze tells a different story. Once Dijkstra and A* (each ~200ms alone
on this maze, since this project's implementations are O(V^2)) enter the mix at N=4, the
parallel case pulls ahead: 237.80ms versus 405.15ms sequential, and it barely grows at all
from N=4 to N=8 (237.80ms to 259.80ms) while the baseline doubles exactly as expected
(405.15ms to 802.25ms), since N=8 is just two round-robin cycles of N=4's workload running
one after another on the main thread but overlapping in the worker pool. This matches the
prediction: Web Worker parallelism is a net win only once per-task work is large enough to
outweigh its fixed overhead, and when it is, total time stays close to flat as N grows,
not linear.

### 4.2 Layer two: a bag of mazes across a worker pool

Hayden's generator produces a batch of randomized mazes of different sizes, either as
separate files or as a single bag-of-mazes file. With a batch in hand, the scheduling
policies covered in class can be compared for how they assign it to a fixed pool of
workers:

- **Block partitioning:** split the batch into one contiguous chunk per worker, handed out
  up front.
- **Interweave partitioning:** round-robin the batch across workers one maze at a time, also
  handed out up front.
- **Bag of tasks:** a shared queue. Each worker pulls its next maze only when it finishes
  its last one. Dynamic, not decided up front.

Since the mazes vary in size, they take different amounts of work. A static policy (Block
or Interweave) can leave some workers idle while others are still busy on a larger maze. Bag of
tasks should balance that out, since no worker sits idle while there is still work in the
queue. This is the comparison that actually matters: not just whether workers help, but
whether a smarter scheduling policy helps more when the work is uneven, which is a real
load-balancing question, not just a speed test.

**What was measured, per policy.** Total wall time for the whole batch, and a per-worker
breakdown of how many mazes each worker ran and how long it spent busy, so the load
imbalance, or lack of it, is visible directly, not just inferred from the total time. A
small hand-built batch already confirmed that all three policies produce identical,
correct results (same paths, same lengths) and only differ in how work is distributed.

**Batch used.** 20 of Hayden's generated mazes (one real bag-of-mazes file), sizes ranging
from 5x13 to 49x50 cells, all solved with BFS, across worker pool sizes of 2, 4, and 8,
three trials each (mean reported).

**Results (milliseconds).**

| Policy | Workers | Total time (mean) | Per-worker busy time: min / max / stdev |
|---|---|---|---|
| Block | 2 | 17.27 | 15.60 / 16.47 / 0.43 |
| Block | 4 | 16.40 | 14.73 / 14.90 / 0.08 |
| Block | 8 | 20.53 | 0.00 / 18.33 / 5.69 |
| Interweave | 2 | 16.57 | 15.33 / 15.37 / 0.02 |
| Interweave | 4 | 16.97 | 14.77 / 15.97 / 0.48 |
| Interweave | 8 | 21.63 | 17.13 / 19.20 / 0.65 |
| Bag of Tasks | 2 | 18.13 | 17.03 / 17.10 / 0.03 |
| Bag of Tasks | 4 | 15.20 | 14.27 / 14.60 / 0.14 |
| Bag of Tasks | 8 | 19.37 | 17.20 / 18.53 / 0.51 |

**What this shows.** At 2 and 4 workers, 20 tasks divide into the pool evenly enough
(10 or 5 per worker) that all three policies stay close to balanced; Block's stdev is
actually lowest at 4 workers. The real difference shows up at 8 workers, where 20 does not
divide evenly. Block partitions tasks into `Math.ceil(20/8) = 3`-task contiguous chunks per
worker, which only covers 7 workers (7 x 3 = 21 > 20); the 8th worker gets an empty slice
and sits completely idle (0.00ms busy) while another worker carries 18.33ms of work alone.
That is a direct, measured instance of the load-imbalance failure mode this comparison set
out to find, not just a theoretical one. Interweave avoids the empty-worker case (round-robin
guarantees every worker gets at least 2 tasks) but still has a wider spread (stdev 0.65)
than Bag of Tasks (stdev 0.51), since it cannot account for the mazes' actual size
differences, only their position in the list. Bag of Tasks has both the lowest spread and
the lowest total time of the three at 8 workers, confirming the hypothesis: dynamic
self-scheduling keeps every worker busy with real work for as long as any work remains,
which matters more as the pool grows relative to the batch size.

### 4.3 A second kind of result, besides speed

A race condition found and fixed earlier while building the app (a stale worker reply
overwriting a different run's state, fixed with a per-panel run counter) is itself a
parallel-programming finding, not just a bugfix. It shows that concurrent code needs
explicit handling for out-of-order completion, which matters for the worker pool in layer
two as well, since Bag of Tasks specifically relies on workers finishing out of order.

## 5. TMG Conversion Exploration

Before switching away from HDX (Section 2), a converter (`converter/`) from the maze text
format to TMG 3.0, the graph file format TravelMapping and HDX use, was built in case it
was needed later. It parses the same maze format as the main app, builds the same
cardinal-only graph, and writes each vertex's row and column as metadata in the TMG output.
It has its own reference implementation used to cross-check shortest-path results, and a
17-test suite covering parsing, graph building, and TMG round-tripping.

This section is kept separate from the main software description in Section 3 because the
converter is not part of the running visualizer; it is a tested, working piece on its own,
and a direct record of the investigation that led to building the visualizer from scratch
instead of on top of HDX.

## 6. Conclusion

This project set out to visualize four maze-solving algorithms side by side and, along
the way, to explore two layers of parallelism: one Web Worker per algorithm, and a
scheduling policy for distributing a batch of mazes across a fixed pool of those workers.
Both layers produced clear, measured results rather than just expected ones.

Layer one shows that Web Worker parallelism is not free: spinning up a worker and copying
data into it costs several milliseconds, which is more than this project's four
algorithms take to run on anything but a large, slow maze. Only once per-task work got
expensive enough (Dijkstra and A* on a 6,400-vertex maze, since this project's
implementations are O(V^2) rather than heap-based) did parallel execution pull ahead, and
by a wide margin once it did: close to flat total time from N=4 to N=8 workers, against a
baseline that doubled exactly as expected. The lesson generalizes past this project: Web
Workers are a tool for real per-task computation, not a free speedup for lightweight work.

Layer two shows the same lesson from the scheduling side. Static policies are fine until
the batch does not divide evenly into the pool; Block partitioning's contiguous chunking
left an entire worker idle at 8 workers on a 20-maze batch, a direct, measured instance of
the load-imbalance problem the comparison was designed to surface. Bag of Tasks, the only
policy that decides assignment at run time instead of up front, had both the lowest total
time and the tightest spread of busy time across workers at that same pool size. Dynamic
self-scheduling earns its complexity precisely when task sizes are uneven and the pool is
large relative to the batch, which is exactly the situation Hayden's randomized maze
generator was built to produce.

Pulling back from HDX (Section 2) also turned out to be the right call for this project's
actual goal. HDX's single-visualization design and missing A* implementation would have
worked against running several independent, comparable algorithms at once; writing the
maze parsing, graph search, and visualization from scratch instead gave a small,
fully-understood codebase that could grow into the worker-pool and scheduling-policy work
in Section 4 without fighting an existing framework's assumptions. The TMG-conversion work
built along the way (Section 5) stayed useful on its own even though it never made it into
the running app, which is itself a small lesson in treating exploratory code as worth
keeping and testing rather than throwing away once the direction changes.

The race condition found while building layer one (Section 4.3) tied both halves of the
project together unexpectedly: the same out-of-order-completion handling that fixed a
stale worker reply from overwriting a live panel is exactly what Bag of Tasks in layer two
depends on to work correctly, since its whole design assumes workers finish out of order.

### Remaining work

- Formatting pass (1.5 spacing, 12pt Times, margins) for final submission.
- Optional UI polish. The software already works; simple is fine.

## References

1. E. W. Dijkstra, "A note on two problems in connexion with graphs," *Numerische
   Mathematik*, vol. 1, pp. 269-271, 1959. Source for Dijkstra's algorithm.
2. P. E. Hart, N. J. Nilsson, and B. Raphael, "A Formal Basis for the Heuristic
   Determination of Minimum Cost Paths," *IEEE Transactions on Systems Science and
   Cybernetics*, vol. 4, no. 2, pp. 100-107, 1968. Source for A*.
3. T. H. Cormen, C. E. Leiserson, R. L. Rivest, and C. Stein, *Introduction to Algorithms*,
   3rd ed. MIT Press, 2009. Reference for BFS/DFS and graph search.
4. J. D. Teresco, "Highway Data and Map Visualizations for Educational Use," in
   *Proceedings of the 43rd ACM Technical Symposium on Computer Science Education
   (SIGCSE '12)*, 2012. The TravelMapping/METAL work the background section builds on.
   [Abstract/BibTeX](https://j.teresco.org/research/publications/sigcse12/abstract.html).
5. TravelMapping/EduTools repository,
   [github.com/TravelMapping/EduTools](https://github.com/TravelMapping/EduTools). Software
   citation for the HDX source that was inspected (forked at
   `github.com/HL5195/EduTools`, commit `77c13a7`).
6. MDN, ["Web Workers API"](https://developer.mozilla.org/en-US/docs/Web/API/Web_Workers_API).
   Reference for the Web Worker/structured-clone model.
7. P. Koopman, ["How to Write an Abstract"](https://users.ece.cmu.edu/~koopman/essays/abstract.html).
   Linked in the assignment. Cited because the Abstract above follows it directly.
