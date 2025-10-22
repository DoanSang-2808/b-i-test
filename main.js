/*
  Dynamic VRP (Vehicle Routing Problem) demo with:
  - Multiple vehicles with capacity limits
  - Real-time (dynamic) request arrivals
  - Vehicle-first selection, then best-position insertion for new requests
  - Optional GA (Genetic Algorithm) to optimize per-vehicle stop ordering

  Usage:
  - Click "Bắt đầu" to run the simulation
  - Toggle auto requests and parameters
  - Press "Thêm yêu cầu ngẫu nhiên" to create a new order
*/

// ------------- Utilities -------------
const randBetween = (min, max) => Math.random() * (max - min) + min;
const randInt = (min, max) => Math.floor(randBetween(min, max + 1));
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

// ------------- Data Models -------------
function createRequest(id, x, y, demand, createdAt) {
  return {
    id,
    x,
    y,
    demand,
    status: "pending", // pending | assigned | served
    assignedVehicleId: null,
    createdAt,
    servedAt: null,
  };
}

function createVehicle(id, capacity, depot, color) {
  return {
    id,
    capacity,
    color,
    depot, // {x, y}
    route: [], // array of request ids (order of visits)
    distanceTraveled: 0,
    // movement state
    position: { x: depot.x, y: depot.y },
    currentLegIndex: -1, // -1 means at depot before starting
    legProgress: 0, // 0..1 along current leg
    speed: 80, // px/sec (adjusted by simSpeed)
  };
}

// Order crossover for permutations
function orderCrossover(p1, p2) {
  const n = p1.length;
  if (n <= 1) return [p1.slice(), p2.slice()];
  const a = randInt(0, n - 2);
  const b = randInt(a + 1, n - 1);
  const child = new Array(n).fill(null);
  for (let i = a; i <= b; i++) child[i] = p1[i];
  let idx = (b + 1) % n;
  for (let k = 0; k < n; k++) {
    const gene = p2[(b + 1 + k) % n];
    if (!child.includes(gene)) {
      child[idx] = gene;
      idx = (idx + 1) % n;
    }
  }
  return [child, null];
}

function mutateSwap(route, rate = 0.2) {
  const arr = route.slice();
  if (arr.length < 2) return arr;
  if (Math.random() < rate) {
    const i = randInt(0, arr.length - 1);
    let j = randInt(0, arr.length - 1);
    if (i === j) j = (j + 1) % arr.length;
    const tmp = arr[i];
    arr[i] = arr[j];
    arr[j] = tmp;
  }
  return arr;
}

// ------------- Simulation -------------
const Simulation = {
  // world/canvas settings
  width: 980,
  height: 600,
  depot: { x: 490, y: 300 },
  vehicles: [],
  requests: [],
  servedCount: 0,
  nextRequestId: 1,
  nextColorIndex: 0,
  colors: ["#60a5fa", "#f59e0b", "#10b981", "#e879f9", "#f472b6", "#22d3ee", "#a3e635", "#f97316", "#f43f5e", "#c084fc"],

  // loop state
  running: false,
  simTime: 0, // seconds
  lastTs: 0,
  simSpeed: 1,

  // request spawning
  autoRequests: true,
  requestIntervalSec: 5,
  spawnAccumulator: 0,

  // GA
  autoGA: true,
  gaTimeMs: 300,
  gaPop: 50,

  // vehicle config
  numVehicles: 4,
  vehicleCapacity: 60,

  ctx: null,

  logLines: [],
  pushLog(line) {
    const ts = this.simTime.toFixed(1).padStart(5, " ");
    this.logLines.unshift(`[${ts}s] ${line}`);
    if (this.logLines.length > 200) this.logLines.pop();
    const logEl = document.getElementById("log");
    if (logEl) logEl.textContent = this.logLines.join("\n");
  },

  // ------------ Init & Reset ------------
  init() {
    const canvas = document.getElementById("vrpCanvas");
    this.ctx = canvas.getContext("2d");
    this.width = canvas.width;
    this.height = canvas.height;
    this.depot = { x: this.width / 2, y: this.height / 2 };

    this.bindUI();
    this.reset();
    this.render(0);
  },

  bindUI() {
    document.getElementById("startBtn").addEventListener("click", () => this.start());
    document.getElementById("pauseBtn").addEventListener("click", () => this.pause());
    document.getElementById("resetBtn").addEventListener("click", () => this.resetFromInputs());
    document.getElementById("addReqBtn").addEventListener("click", () => this.addRandomRequest());

    const simSpeedEl = document.getElementById("simSpeed");
    simSpeedEl.addEventListener("input", () => {
      this.simSpeed = parseFloat(simSpeedEl.value) || 1;
    });

    const autoReqEl = document.getElementById("autoRequests");
    autoReqEl.addEventListener("change", () => {
      this.autoRequests = autoReqEl.checked;
    });

    const reqIntervalEl = document.getElementById("reqInterval");
    reqIntervalEl.addEventListener("change", () => {
      this.requestIntervalSec = clamp(parseInt(reqIntervalEl.value, 10) || 5, 1, 60);
    });

    const autoGAEl = document.getElementById("autoGA");
    autoGAEl.addEventListener("change", () => {
      this.autoGA = autoGAEl.checked;
    });

    const gaTimeEl = document.getElementById("gaTimeMs");
    gaTimeEl.addEventListener("change", () => {
      this.gaTimeMs = clamp(parseInt(gaTimeEl.value, 10) || 300, 50, 10000);
    });

    const gaPopEl = document.getElementById("gaPop");
    gaPopEl.addEventListener("change", () => {
      this.gaPop = clamp(parseInt(gaPopEl.value, 10) || 50, 10, 500);
    });
  },

  resetFromInputs() {
    const nVeh = clamp(parseInt(document.getElementById("numVehicles").value, 10) || 4, 1, 10);
    const cap = clamp(parseInt(document.getElementById("vehicleCapacity").value, 10) || 60, 1, 10000);
    this.numVehicles = nVeh;
    this.vehicleCapacity = cap;
    this.reset();
  },

  reset() {
    this.running = false;
    this.simTime = 0;
    this.lastTs = 0;
    this.spawnAccumulator = 0;
    this.servedCount = 0;
    this.nextRequestId = 1;
    this.nextColorIndex = 0;
    this.logLines = [];

    // init vehicles
    this.vehicles = [];
    for (let i = 0; i < this.numVehicles; i++) {
      const color = this.colors[this.nextColorIndex % this.colors.length];
      this.nextColorIndex++;
      this.vehicles.push(createVehicle(i + 1, this.vehicleCapacity, this.depot, color));
    }

    // initial requests for scenario
    this.requests = [];
    for (let i = 0; i < 8; i++) {
      this.addRandomRequest(false); // do not auto-optimize during bulk seed
    }
    this.updateVehicleAssignmentsSummary();
    this.pushLog("Khởi tạo mô phỏng với yêu cầu ban đầu và xe.");
    this.render(0);
    this.refreshMetrics();
  },

  // ------------ Requests ------------
  addRandomRequest(runOptimize = true) {
    const margin = 40;
    const x = randBetween(margin, this.width - margin);
    const y = randBetween(margin, this.height - margin);
    const demand = randInt(4, 20);
    const req = createRequest(this.nextRequestId++, x, y, demand, this.simTime);
    this.requests.push(req);
    this.pushLog(`Yêu cầu mới #${req.id} (d=${demand}) tại (${req.x.toFixed(0)}, ${req.y.toFixed(0)})`);
    this.assignNewRequestVehicleFirst(req, runOptimize);
    this.refreshMetrics();
    return req;
  },

  // Stage 1: choose vehicle first, then Stage 2: best insertion index in that vehicle
  assignNewRequestVehicleFirst(req, runOptimize = true) {
    const candidateVehicles = this.vehicles.filter(v => this.computeRouteDemand(v.route) + req.demand <= v.capacity);
    if (candidateVehicles.length === 0) {
      this.pushLog(`Không có xe đủ tải trọng nhận yêu cầu #${req.id}. Đang chờ...`);
      return; // stays pending
    }

    // Vehicle-first: pick the vehicle whose current route end (or depot) is nearest to the request
    let bestVehicle = null;
    let bestVehicleScore = Infinity;
    for (const v of candidateVehicles) {
      const tailPoint = this.getVehicleTailPoint(v);
      const d = dist(tailPoint, req);
      if (d < bestVehicleScore) {
        bestVehicleScore = d;
        bestVehicle = v;
      }
    }

    // Best insertion position within the chosen vehicle to minimize distance increase
    const [bestIdx, bestIncrease] = this.findBestInsertionIndex(bestVehicle, req.id);
    if (bestIdx === -1) {
      // as a fallback, append to end
      bestVehicle.route.push(req.id);
    } else {
      bestVehicle.route.splice(bestIdx, 0, req.id);
    }
    req.status = "assigned";
    req.assignedVehicleId = bestVehicle.id;
    this.pushLog(`Chèn yêu cầu #${req.id} vào xe #${bestVehicle.id} (Δd≈${bestIncrease.toFixed(1)})`);

    // optional quick GA refine only for the affected vehicle
    if (runOptimize && this.autoGA) {
      this.optimizeVehicleRouteGA(bestVehicle);
    }

    this.updateVehicleAssignmentsSummary();
  },

  getVehicleTailPoint(vehicle) {
    if (vehicle.route.length === 0) return vehicle.position; // likely at depot
    const lastReqId = vehicle.route[vehicle.route.length - 1];
    const lastReq = this.requests.find(r => r.id === lastReqId);
    return lastReq ? { x: lastReq.x, y: lastReq.y } : vehicle.position;
  },

  computeRouteDemand(route) {
    let sum = 0;
    for (const id of route) {
      const r = this.requests.find(rr => rr.id === id);
      if (r) sum += r.demand;
    }
    return sum;
  },

  routeDistance(vehicle, route) {
    const depot = vehicle.depot;
    if (route.length === 0) return 0;
    const start = { x: vehicle.position.x, y: vehicle.position.y };
    let dsum = dist(start, this.reqById(route[0]));
    for (let i = 0; i < route.length - 1; i++) {
      dsum += dist(this.reqById(route[i]), this.reqById(route[i + 1]));
    }
    dsum += dist(this.reqById(route[route.length - 1]), depot);
    return dsum;
  },

  routeDistanceIncreaseIfInsert(vehicle, route, newReqId, idx) {
    const depot = vehicle.depot;
    const reqNew = this.reqById(newReqId);
    if (!reqNew) return Infinity;
    if (route.length === 0) return dist(depot, reqNew) * 2; // depot -> req -> depot
    const prev = idx === 0 ? depot : this.reqById(route[idx - 1]);
    const next = idx >= route.length ? depot : this.reqById(route[idx]);
    const before = dist(prev, next);
    const after = dist(prev, reqNew) + dist(reqNew, next);
    return after - before;
  },

  findBestInsertionIndex(vehicle, newReqId) {
    const route = vehicle.route.slice();
    let bestIdx = -1;
    let bestIncrease = Infinity;
    for (let i = 0; i <= route.length; i++) {
      const inc = this.routeDistanceIncreaseIfInsert(vehicle, route, newReqId, i);
      if (inc < bestIncrease) {
        bestIncrease = inc;
        bestIdx = i;
      }
    }
    return [bestIdx, bestIncrease];
  },

  reqById(id) { return this.requests.find(r => r.id === id); },

  // ------------ GA per vehicle ------------
  optimizeVehicleRouteGA(vehicle) {
    const baseRoute = vehicle.route.slice();
    if (baseRoute.length <= 2) return; // not worth optimizing

    const capacity = vehicle.capacity;
    const demands = baseRoute.map(id => this.reqById(id)?.demand || 0);
    const sumDemand = demands.reduce((a, b) => a + b, 0);
    if (sumDemand > capacity) return; // safety

    const popSize = this.gaPop;
    const start = performance.now();

    // Initialize population
    const population = [];
    const mkRandomPerm = () => {
      const arr = baseRoute.slice();
      for (let i = arr.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [arr[i], arr[j]] = [arr[j], arr[i]];
      }
      return arr;
    };
    population.push(baseRoute.slice());
    for (let i = 1; i < popSize; i++) population.push(mkRandomPerm());

    const fitness = (perm) => -this.routeDistance(vehicle, perm); // maximize fitness -> minimize distance

    const tournament = () => {
      const k = 3;
      let bestP = null;
      let bestF = -Infinity;
      for (let i = 0; i < k; i++) {
        const ind = population[randInt(0, population.length - 1)];
        const f = fitness(ind);
        if (f > bestF) { bestF = f; bestP = ind; }
      }
      return bestP.slice();
    };

    let best = baseRoute.slice();
    let bestF = fitness(best);

    while (performance.now() - start < this.gaTimeMs) {
      const nextPop = [];
      // elitism
      nextPop.push(best.slice());
      while (nextPop.length < popSize) {
        const p1 = tournament();
        const p2 = tournament();
        const [c1] = orderCrossover(p1, p2);
        const child = mutateSwap(c1, 0.2);
        nextPop.push(child);
      }
      // evaluate
      for (const ind of nextPop) {
        const f = fitness(ind);
        if (f > bestF) { bestF = f; best = ind.slice(); }
      }
      population.length = 0;
      Array.prototype.push.apply(population, nextPop);
    }

    vehicle.route = best.slice();
    this.pushLog(`GA tối ưu xe #${vehicle.id}: d≈${(-bestF).toFixed(1)}`);
  },

  // ------------ Update Loop ------------
  start() {
    if (this.running) return;
    this.running = true;
    this.lastTs = performance.now();
    const step = (ts) => {
      if (!this.running) return;
      const dtMs = ts - this.lastTs;
      this.lastTs = ts;
      const dt = (dtMs / 1000) * this.simSpeed;
      this.tick(dt);
      this.render(dt);
      requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  },

  pause() { this.running = false; },

  tick(dt) {
    this.simTime += dt;
    // spawn dynamic requests
    if (this.autoRequests) {
      this.spawnAccumulator += dt;
      if (this.spawnAccumulator >= this.requestIntervalSec) {
        this.spawnAccumulator = 0;
        this.addRandomRequest();
      }
    }

    // move vehicles and serve if arrived
    for (const v of this.vehicles) {
      this.advanceVehicle(v, dt);
    }

    this.refreshMetrics();
  },

  advanceVehicle(vehicle, dt) {
    const pathPoints = this.buildVehiclePathPoints(vehicle);
    if (pathPoints.length < 2) {
      // stay at depot
      vehicle.position.x = vehicle.depot.x;
      vehicle.position.y = vehicle.depot.y;
      vehicle.currentLegIndex = -1;
      vehicle.legProgress = 0;
      return;
    }

    // If just started or route changed, reset indices
    if (vehicle.currentLegIndex < 0 || vehicle.currentLegIndex >= pathPoints.length - 1) {
      vehicle.currentLegIndex = 0;
      vehicle.legProgress = 0;
    }

    const speed = vehicle.speed; // px/sec
    let remainingDistToTravel = speed * dt;

    while (remainingDistToTravel > 0) {
      const i = vehicle.currentLegIndex;
      if (i >= pathPoints.length - 1) break;
      const a = pathPoints[i];
      const b = pathPoints[i + 1];
      const legLen = dist(a, b);
      const posOnLeg = vehicle.legProgress * legLen;
      const remOnLeg = legLen - posOnLeg;
      const move = Math.min(remOnLeg, remainingDistToTravel);
      const newPosOnLeg = posOnLeg + move;
      const t = legLen > 0 ? newPosOnLeg / legLen : 1;
      vehicle.position.x = a.x + (b.x - a.x) * t;
      vehicle.position.y = a.y + (b.y - a.y) * t;
      vehicle.legProgress = t;
      vehicle.distanceTraveled += move;
      remainingDistToTravel -= move;
      if (Math.abs(legLen - newPosOnLeg) < 1e-3) {
        // reached node
        vehicle.currentLegIndex += 1;
        vehicle.legProgress = 0;
        this.checkServeAtNode(vehicle, pathPoints, vehicle.currentLegIndex);
      }
      if (vehicle.currentLegIndex >= pathPoints.length - 1) break;
    }
  },

  buildVehiclePathPoints(vehicle) {
    // If no stops, no path to follow
    if (vehicle.route.length === 0) return [];
    // Start from current position to avoid teleporting when route changes dynamically
    const pts = [{ x: vehicle.position.x, y: vehicle.position.y }];
    for (const id of vehicle.route) {
      const r = this.reqById(id);
      if (r) pts.push({ x: r.x, y: r.y, requestId: r.id });
    }
    pts.push(vehicle.depot);
    return pts;
  },

  checkServeAtNode(vehicle, pts, legIndex) {
    // when arriving at a request node, mark served
    // legIndex points to end of leg, so node index = legIndex
    const node = pts[legIndex];
    if (!node || node.requestId == null) return;
    const req = this.reqById(node.requestId);
    if (req && req.status !== "served") {
      req.status = "served";
      req.servedAt = this.simTime;
      this.servedCount += 1;
      this.pushLog(`Xe #${vehicle.id} phục vụ yêu cầu #${req.id}.`);
      // remove from route once served to avoid double serving
      const idx = vehicle.route.indexOf(req.id);
      if (idx >= 0) vehicle.route.splice(idx, 1);
      // reset traversal to recompute path indices next tick
      vehicle.currentLegIndex = -1;
      vehicle.legProgress = 0;
    }
  },

  // ------------ UI Updates & Draw ------------
  refreshMetrics() {
    const simTimeEl = document.getElementById("simTime");
    const numReqEl = document.getElementById("numReq");
    const servedReqEl = document.getElementById("servedReq");
    const pendingReqEl = document.getElementById("pendingReq");
    const totalDistEl = document.getElementById("totalDist");
    const vehicleList = document.getElementById("vehicleList");

    const totalDist = this.vehicles.reduce((s, v) => s + v.distanceTraveled, 0);
    const pending = this.requests.filter(r => r.status === "pending").length;

    if (simTimeEl) simTimeEl.textContent = `${this.simTime.toFixed(1)}s`;
    if (numReqEl) numReqEl.textContent = `${this.requests.length}`;
    if (servedReqEl) servedReqEl.textContent = `${this.servedCount}`;
    if (pendingReqEl) pendingReqEl.textContent = `${pending}`;
    if (totalDistEl) totalDistEl.textContent = `${totalDist.toFixed(1)}`;

    if (vehicleList) {
      vehicleList.innerHTML = "";
      for (const v of this.vehicles) {
        const used = this.computeRouteDemand(v.route);
        const li = document.createElement("li");
        li.textContent = `Xe #${v.id} | tải: ${used}/${v.capacity} | điểm dừng: ${v.route.length}`;
        li.style.color = v.color;
        vehicleList.appendChild(li);
      }
    }
  },

  render() {
    const ctx = this.ctx;
    ctx.clearRect(0, 0, this.width, this.height);

    // grid background
    ctx.save();
    ctx.strokeStyle = "#111827";
    ctx.lineWidth = 1;
    for (let x = 0; x < this.width; x += 40) {
      ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, this.height); ctx.stroke();
    }
    for (let y = 0; y < this.height; y += 40) {
      ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(this.width, y); ctx.stroke();
    }
    ctx.restore();

    // draw routes
    for (const v of this.vehicles) {
      const pts = this.buildVehiclePathPoints(v);
      if (pts.length >= 2) {
        ctx.strokeStyle = v.color;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(pts[0].x, pts[0].y);
        for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
        ctx.stroke();
      }
    }

    // draw depot
    this.drawCircle(this.depot.x, this.depot.y, 8, "#22d3ee", "#1f2937");
    this.drawText(this.depot.x + 10, this.depot.y - 10, "DEPOT", "#9ca3af");

    // draw requests
    for (const r of this.requests) {
      const color = r.status === "served" ? "#374151" : r.status === "assigned" ? "#f59e0b" : "#ef4444";
      this.drawCircle(r.x, r.y, 5, color, "#111827");
      if (r.status !== "served") {
        this.drawText(r.x + 6, r.y + 4, `#${r.id}(${r.demand})`, "#9ca3af");
      }
    }

    // draw vehicles
    for (const v of this.vehicles) {
      this.drawCircle(v.position.x, v.position.y, 6, v.color, "#111827");
      this.drawText(v.position.x + 8, v.position.y - 8, `Xe ${v.id}`, v.color);
    }
  },

  drawCircle(x, y, r, fill, stroke) {
    const ctx = this.ctx;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    if (fill) { ctx.fillStyle = fill; ctx.fill(); }
    if (stroke) { ctx.strokeStyle = stroke; ctx.stroke(); }
  },

  drawText(x, y, text, color = "#e5e7eb") {
    const ctx = this.ctx;
    ctx.fillStyle = color;
    ctx.font = "12px ui-sans-serif";
    ctx.fillText(text, x, y);
  },

  updateVehicleAssignmentsSummary() {
    // update pending flag for requests that became assigned
    for (const r of this.requests) {
      if (r.assignedVehicleId && r.status === "pending") r.status = "assigned";
    }
  },
};

// Init when DOM is ready
window.addEventListener("DOMContentLoaded", () => {
  Simulation.init();
});
