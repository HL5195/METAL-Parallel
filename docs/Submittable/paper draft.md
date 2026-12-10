# METAL Parallel Maze Visualizer - Paper Draft

*First draft. Formatting (1.5 spacing, 12pt Times, margins) comes later. This is about
content. Section 4's results are still pending, noted where that happens.*

**Title (working):** *Parallel Visualization of Maze-Solving Algorithms: A From-Scratch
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
of mazes out to a fixed pool of workers. The software is complete and tested. This draft
lays out the design, the parallel-performance methodology, and a race-condition finding
from building it; the performance measurements themselves are still being collected.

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
methodology and expected results for both layers of parallelism (Section 4); the
TMG-conversion work that was built but not used in the running app (Section 5); and what
was learned, plus remaining work (Section 6).

## 2. Background: METAL and HDX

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

### 3.2 Maze representation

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

### 3.3 Algorithms

`app/algorithms.js` implements BFS, DFS, Dijkstra (a simple O(V^2) linear scan, not a heap,
since these mazes are small enough that it does not matter, and it is easier to verify by
hand), and A* with a Euclidean-distance heuristic. All four are plain functions over the
adjacency list from `maze.js`, sharing a `reconstructPath` helper that walks the parent map
back to the start.

### 3.4 Parallelism model, layer one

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

### 3.5 Parallelism model, layer two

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

### 3.6 User interface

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

### 3.7 Current status

The visualizer works for everything above. It has been tested directly in a browser against
hand-verified mazes: uploading, pasting, running all four algorithms across several mazes
and panels at once, pausing and resuming, switching a panel's maze mid-run, removing a
panel mid-run, replacing a maze in place, and running a batch of mazes of mixed sizes
through all three scheduling policies. Every result matches independently computed ground
truth exactly, with no console errors. A random maze generator used only for testing was
removed; it was never part of the actual scope.

With the software working, the next step is measuring parallel performance, covered below.

## 4. Parallel Programming Analysis

*Methodology for both layers of parallelism. Results are still being collected; this
section lays out what is being measured and what is expected.*

### 4.1 Layer one: one algorithm, one Web Worker

**What is being measured.** What running each algorithm in its own Web Worker buys over
running the same algorithms one after another on the main thread, and what it costs in
message-passing overhead.

**Two conditions.**
- *Baseline:* run N algorithms one after another on the main thread, no workers. Time from
  start to finish.
- *Parallel:* run the same N algorithms, each in its own worker, started together. Time
  from first dispatch to last reply.

**What varies.** N (1, 2, 4, 8 panels) and maze size, to see whether message-passing
overhead outweighs the time saved on small mazes.

**What is already built.** Each panel already reports `elapsedMs` (the worker's own
compute time, timed inside `worker.js`) and `wallMs` (the main thread's view, timed from
dispatch to reply, so it includes thread spin-up and the structured-clone copy). The gap
between the two is the message-passing overhead needed for this analysis. Running many
panels at once and collecting these numbers into a table, instead of reading them off the
UI by hand, still needs to be automated.

**What will be reported.** The machine's core count (`navigator.hardwareConcurrency`),
browser, and OS, since a worker's real parallelism is capped by available cores.

**What is expected.** Flat total time for the parallel case as N grows, up to the core
count, versus roughly linear growth for the baseline. The parallel case should then start
slowing too once N passes the core count, which will be tested past that point on purpose,
not just within the easy range.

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

**What will be measured, per policy.** Total wall time for the whole batch, and a
per-worker breakdown of how many mazes each worker ran and how long it spent busy, so the
load imbalance, or lack of it, is visible directly, not just inferred from the total time. A
small hand-built batch has already confirmed that all three policies produce identical,
correct results (same paths, same lengths) and only differ in how work is distributed;
collecting results on a large, Hayden-generated batch is the remaining step.

**What is expected.** Bag of tasks should keep workers' busy time closer to even than Block
does, with Interweave somewhere in between.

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

*To be written once Section 4's results are in. Will cover: what the project demonstrates
about Web Worker parallelism and scheduling policy choice, what was learned from the
METAL/HDX investigation even though it was not used directly, and remaining work.*

### Remaining work

- Automate layer one's measurements into a table instead of reading them off the UI.
- Collect layer two's measurements on a large, Hayden-generated batch of mazes.
- Write the Conclusion once those results are in.
- Write the Abstract's final version once the whole paper is stable (this draft's Abstract
  is a first pass).
- Optional UI polish. The software already works; simple is fine.

## References (working list)

*Confirmed by search, not from memory. Two still need the instructor's input.*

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
5. METAL project site, [courses.teresco.org/metal](https://courses.teresco.org/metal/).
   Describes HDX directly. **Need to confirm with the instructor** which citation form is
   wanted here. No standalone paper for HDX itself was found.
6. TravelMapping/EduTools repository,
   [github.com/TravelMapping/EduTools](https://github.com/TravelMapping/EduTools). Software
   citation for the HDX source that was inspected (forked at
   `github.com/HL5195/EduTools`, commit `77c13a7`).
7. MDN, ["Web Workers API"](https://developer.mozilla.org/en-US/docs/Web/API/Web_Workers_API).
   Reference for the Web Worker/structured-clone model.
8. P. Koopman, ["How to Write an Abstract"](https://users.ece.cmu.edu/~koopman/essays/abstract.html).
   Linked in the assignment. Cited because the Abstract above follows it directly.
9. *(placeholder)* The course's parallel-programming textbook or notes, for Section 4's
   terminology. Still needs to be picked.
