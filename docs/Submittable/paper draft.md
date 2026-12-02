# METAL Parallel Maze Visualizer - Paper Draft

*Working draft, filled in one section at a time. Formatting (1.5 spacing, 12pt Times,
margins) comes later. This is about content.*

---

## Outline

**Title:** (working) *Parallel Visualization of Maze-Solving Algorithms: A From-Scratch
Alternative to METAL/HDX Reuse*
**Author:** Howard Li

1. **Abstract**: written last, once the rest is stable.
2. **Introduction**: the general topic, my specific angle, and a roadmap of the
   sections below. *[Not written.]*
3. **Background: METAL/HDX**: what METAL and the Highway Data Examiner provide, and
   why I needed something different (independent algorithm instances; A* doesn't exist
   in HDX at all). *[Not written. See Design Pivot below for the content.]*
4. **Software design and implementation**: maze format, algorithms, the Web Worker
   model, the UI, current status. ***[Done.]***
5. **Parallel programming analysis**: two layers of parallelism. First, what running
   each algorithm in its own Web Worker buys me over a single-threaded baseline.
   Second, once a bag of many mazes exists, how Block, Cyclic, and Bag of Tasks
   scheduling compare when distributing that bag across a pool of workers.
   ***[Methodology sketched below. Results not in yet.]***
6. **TMG conversion exploration** (`converter/`): own section, appendix, or cut.
   *[Placement not decided.]*
7. **Conclusion**: what I built and learned, future work. *[Not written.]*
8. **References**: see below.

---

## Software Design and Implementation Status

### Overview

My project is a browser-based maze visualizer that runs several pathfinding algorithms
side by side, each in its own animated panel, so I can compare them directly. A user
loads one or more mazes as plain text, assigns each panel an algorithm (BFS, DFS,
Dijkstra, or A*), and watches them all run at once, with live stats per panel (path
length, cells visited, time). It's a small, dependency-free static web page: no build
step, no npm packages, no framework. It's served by a 31-line Node script
(`app/serve.js`) using only the built-in `http` and `fs` modules.

### Design pivot: why not METAL/HDX

My original plan was to reuse HighwayDataExaminer (HDX), the algorithm-visualization
engine from the TravelMapping EduTools codebase: convert mazes into TMG format and run
HDX's own BFS/DFS/Dijkstra code on them. Reading the actual HDX source, I found this was
possible. `hdxav-travspan.js` already implements BFS, DFS, RFS, Dijkstra, and Prim's
algorithm on a shared engine, but HDX is built around global, singleton state: one
visualization, one graph, at a time. Running several independent algorithms side by
side, which is the actual point of this project, meant fighting that design instead of
building the comparison tool. HDX also has no A* implementation at all, so I'd have had
to write that from scratch regardless.

I switched to a from-scratch build: plain JavaScript graph-search functions, no
dependencies, each easy to run independently per panel. This traded reusing an existing
tool for a small, fully understood codebase that's actually suited to running several
algorithms in parallel. I kept the TMG-conversion work (`converter/`) in the repo as a
record of that investigation, and because it became a useful, tested piece on its own.
It's just not part of the running app.

My partner Hayden joined partway through the project. He builds a generator that
produces a bag of randomized mazes of different sizes; I build and maintain the
visualizer itself. To make his generated mazes easier to load, I loosened the maze
parser: a maze with no explicit start or end marker now defaults to the top-left and
bottom-right cells, and a space counts as open space the same way the open character
does.

### Maze representation

Mazes are plain `.txt` files using a wall-segment format: for an *R*-row by *C*-column
maze, the file is a (2R+1)-by-(2C+1) grid of characters. Cell centers sit at odd/odd
positions; the character between two cells marks whether the wall between them is open.
`#` is a wall, `/` is an opening, `S` and `E` mark the start and end. I chose this over a
plain cell-occupancy grid because it can represent walls between cells directly, which
maps cleanly onto graph edges once parsed.

`app/maze.js` parses this (`parseMazeText`) and builds the adjacency list
(`buildAdjacency`). Movement is cardinal only: up, down, left, right. I removed
diagonal movement after finding it let paths cut through closed corners, between two
walls that were each individually shut. Dropping diagonals entirely kept the model
simple and matches how someone would actually walk through a hand-drawn maze.

### Algorithms

`app/algorithms.js` implements BFS, DFS, Dijkstra (a simple O(V^2) linear scan, not a
heap, since these mazes are small enough that it doesn't matter, and it's easier to
verify by hand), and A* with a Euclidean-distance heuristic. All four are plain
functions over the adjacency list from `maze.js`, sharing a `reconstructPath` helper
that walks the parent map back to the start.

### Parallelism model

Each panel runs its algorithm in its own Web Worker (`app/worker.js`), a real OS
thread, not a simulated one. The main thread sends the worker the maze graph and
algorithm name; the browser copies that data into the worker's own memory, so each
worker computes independently of the main thread and of every other worker. This is the
project's parallel-programming core: several algorithms running at once, each animating
in real time at its own pace.

The main thread never recomputes anything. It gets back a finished trace and animates
it, at a speed proportional to how many cells that run visited. I found a bug here
during testing: a fixed step-count-per-tick formula made a shorter run (DFS) animate
longer than a longer one (BFS/Dijkstra), just from rounding. Scaling the animation speed
to each run's own visited count fixed it.

### User interface

`app/index.html` and `app/main.js` make up the page: upload or paste a maze, pick an
algorithm and maze per panel, pause/resume or remove a panel, a global "Run All" and
speed slider, and an "Add panel" button. Both panels and mazes are open-ended lists, not
fixed slots. I can load any number of mazes and open any number of panels, each pointed
at any maze. Re-uploading to a slot already in use replaces that maze for every panel
using it. A per-panel run counter stops a stale worker reply (from a panel that got
reset, switched mazes, or was removed mid-run) from landing on the wrong run.

### Current status

The visualizer works for everything above. I've tested it directly in a browser against
hand-verified mazes: uploading, pasting, running all four algorithms across several
mazes and panels at once, pausing/resuming, switching a panel's maze mid-run, removing a
panel mid-run, replacing a maze in place. Every result matches independently-computed
ground truth exactly, with no console errors. I removed a random maze generator I'd used
only for testing. It was never part of the actual scope.

The `converter/` codebase (maze text to TMG format, for possible HDX use later) stays in
the repo as a tested, separate piece: it parses the same maze format, builds the same
cardinal-only graph, and writes TMG 3.0 files with each vertex's row/column as metadata.
It has its own reference implementation used to cross-check shortest-path results, and a
17-test suite covering parsing, graph building, and TMG round-tripping. It isn't wired
into the visualizer.

With the software working, the next step is measuring parallel performance, covered
below.

---

## Planned Parallel-Performance Evaluation

*Methodology for paper section 5. No results yet. This is the plan, to be run this
week.*

This has two layers, matching the two kinds of parallelism in the app.

### Layer 1: one algorithm, one Web Worker

**What I'm measuring.** What running each algorithm in its own Web Worker buys me over
running the same algorithms one after another on the main thread, and what it costs in
message-passing overhead.

**Two conditions.**
- *Baseline:* run N algorithms one after another on the main thread, no workers. Time
  from start to finish.
- *Parallel:* run the same N algorithms, each in its own worker, started together. Time
  from first dispatch to last reply.

**What varies.** N (1, 2, 4, 8 panels) and maze size, to see whether message-passing
overhead outweighs the time saved on small mazes.

**What's already built.** Each panel already reports `elapsedMs` (the worker's own
compute time, timed inside `worker.js`) and `wallMs` (the main thread's view, timed
from dispatch to reply, so it includes thread spin-up and the structured-clone copy).
The gap between the two is the message-passing overhead I need. I still need to
automate running many panels at once and collecting these numbers into a table instead
of reading them off the UI by hand.

**What I'll report.** The machine's core count (`navigator.hardwareConcurrency`),
browser, and OS, since a worker's real parallelism is capped by available cores.

**What I expect.** Flat total time for the parallel case as N grows, up to the core
count, versus roughly linear growth for the baseline. Then the parallel case should
start slowing too once N passes the core count. I'll test past that point on purpose,
not just within the easy range.

### Layer 2: a bag of mazes across a worker pool

Hayden is building a generator that produces many randomized mazes of different sizes.
Once I have a batch of them, I can compare how different scheduling policies, the ones
covered in class, assign that batch to a fixed pool of workers:

- **Block partitioning:** split the batch into one contiguous chunk per worker, handed
  out up front.
- **Cyclic partitioning:** round-robin the batch across workers one maze at a time,
  also handed out up front.
- **Bag of tasks:** a shared queue. Each worker pulls its next maze only when it
  finishes its last one. Dynamic, not decided up front.

Since the mazes vary in size, they take different amounts of work. A static policy
(Block or Cyclic) can leave some workers idle while others are still busy on a big
maze. Bag of tasks should balance that out, since no worker sits idle while there's
still work in the queue. This is the comparison I actually want: not just "do workers
help," but "does a smarter scheduling policy help more when the work is uneven," which
is a real load-balancing question, not just a speed test.

**What I'll measure, per policy.** Total wall time for the whole batch, and a
per-worker breakdown of how many mazes each worker ran and how long it spent busy, so
the load imbalance (or lack of it) is visible directly, not just inferred from the
total time.

**What I expect.** Bag of tasks should keep workers' busy time closer to even than
Block does, with Cyclic somewhere in between. All three should produce the same
correctness results (same paths, same lengths); only the scheduling should differ.

### A second kind of result, besides speed

The race condition I found and fixed earlier while building the app (a stale worker
reply overwriting a different run's state, fixed with a per-panel run counter) is
itself a parallel-programming finding, not just a bugfix. It shows that concurrent code
needs explicit handling for out-of-order completion, which matters for the worker pool
in Layer 2 too, since Bag of Tasks specifically relies on workers finishing out of
order.

### Remaining work

- Automate Layer 1's measurements into a table instead of reading them off the UI.
- Build the worker pool and the three scheduling policies for Layer 2, and import a
  batch of Hayden's generated mazes to run through them.
- Decide where the TMG converter work goes: its own section, an appendix, or cut.
- Optional UI polish. It already works; simple is fine.

---

## References (working list)

*Confirmed by search, not from memory. Two still need my instructor's input.*

1. E. W. Dijkstra, "A note on two problems in connexion with graphs," *Numerische
   Mathematik*, vol. 1, pp. 269-271, 1959. Source for Dijkstra's algorithm.
2. P. E. Hart, N. J. Nilsson, and B. Raphael, "A Formal Basis for the Heuristic
   Determination of Minimum Cost Paths," *IEEE Transactions on Systems Science and
   Cybernetics*, vol. 4, no. 2, pp. 100-107, 1968. Source for A*.
3. T. H. Cormen, C. E. Leiserson, R. L. Rivest, and C. Stein, *Introduction to
   Algorithms*, 3rd ed. MIT Press, 2009. Reference for BFS/DFS and graph search.
4. J. D. Teresco, "Highway Data and Map Visualizations for Educational Use," in
   *Proceedings of the 43rd ACM Technical Symposium on Computer Science Education
   (SIGCSE '12)*, 2012. The TravelMapping/METAL work my background section builds on.
   [Abstract/BibTeX](https://j.teresco.org/research/publications/sigcse12/abstract.html).
5. METAL project site, [courses.teresco.org/metal](https://courses.teresco.org/metal/).
   Describes HDX directly. **Need to ask my instructor** which citation form he wants
   here. I found no standalone paper for HDX itself.
6. TravelMapping/EduTools repository,
   [github.com/TravelMapping/EduTools](https://github.com/TravelMapping/EduTools).
   Software citation for the HDX source I inspected (forked at
   `github.com/HL5195/EduTools`, commit `77c13a7`).
7. MDN, ["Web Workers API"](https://developer.mozilla.org/en-US/docs/Web/API/Web_Workers_API).
   Reference for the Web Worker/structured-clone model.
8. P. Koopman, ["How to Write an Abstract"](https://users.ece.cmu.edu/~koopman/essays/abstract.html).
   Linked in the assignment. Cited because my Abstract will follow it directly.
9. *(placeholder)* My course's parallel-programming textbook or notes, for section 5's
   terminology. Need to pick this myself.
