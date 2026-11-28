// Mini-map (turns with the camera), full-screen map with a waypoint, and a GPS
// route along the roads. Plain 2D canvas, works with the mouse and with fingers:
// tap the mini-map (or press M) to open the big map, tap the map to drop a
// waypoint, drag to move, pinch / wheel / buttons to zoom, X to close.
import { MAP, Rect } from './world';

type P = { x: number; z: number };
export interface Blip { x: number; z: number; kind: 'car' | 'enemy' | 'person' }
export interface MapState {
  pos: P;
  heading: number; // where the player (or the vehicle) faces, radians (0 = +Z)
  camYaw: number; // the mini-map turns with the camera
  blips: Blip[];
}

const PX = 2; // pixels per meter on the static map image
const C = {
  sea: '#1b4763', land: '#33402f', sand: '#a8976c', walk: '#5b6166', road: '#8a8f96',
  building: '#1c2128', buildingEdge: '#59636e', wood: '#8a6a44', pad: '#4a4f56',
  route: '#b45cff', waypoint: '#c86bff', player: '#ffffff',
};

// ---------------------------------------------------------------- GPS (shortest path on the road centre lines)

interface Graph { nodes: P[]; adj: { to: number; d: number }[][]; segs: { a: P; b: P; ids: { t: number; id: number }[] }[] }

function buildGraph(lanes: Rect[]): Graph {
  const nodes: P[] = [];
  const index = new Map<string, number>();
  const node = (p: P) => {
    const key = `${Math.round(p.x * 10)},${Math.round(p.z * 10)}`;
    let i = index.get(key);
    if (i === undefined) { i = nodes.length; nodes.push(p); index.set(key, i); }
    return i;
  };
  const segs = lanes.map(([x0, z0, x1, z1]) => ({ a: { x: x0, z: z0 }, b: { x: x1, z: z1 }, ts: [0, 1] as number[] }));
  // crossings (and T junctions) split the segments
  for (let i = 0; i < segs.length; i++) {
    for (let j = i + 1; j < segs.length; j++) {
      const s = segs[i], q = segs[j];
      const rx = s.b.x - s.a.x, rz = s.b.z - s.a.z, sx = q.b.x - q.a.x, sz = q.b.z - q.a.z;
      const den = rx * sz - rz * sx;
      if (Math.abs(den) < 1e-9) continue;
      const qx = q.a.x - s.a.x, qz = q.a.z - s.a.z;
      const t = (qx * sz - qz * sx) / den, u = (qx * rz - qz * rx) / den;
      const e = 1e-6;
      if (t >= -e && t <= 1 + e && u >= -e && u <= 1 + e) { s.ts.push(t); q.ts.push(u); }
    }
  }
  const adj: { to: number; d: number }[][] = [];
  const out = segs.map((s) => {
    const ts = [...new Set(s.ts.map((t) => Math.round(t * 1e6) / 1e6))].sort((a, b) => a - b);
    const ids = ts.map((t) => ({ t, id: node(lerp(s.a, s.b, t)) }));
    return { a: s.a, b: s.b, ids };
  });
  for (let i = 0; i < nodes.length; i++) adj.push([]);
  for (const s of out) {
    for (let k = 1; k < s.ids.length; k++) {
      const a = s.ids[k - 1].id, b = s.ids[k].id, d = dist(nodes[a], nodes[b]);
      adj[a].push({ to: b, d }); adj[b].push({ to: a, d });
    }
  }
  return { nodes, adj, segs: out };
}

const lerp = (a: P, b: P, t: number): P => ({ x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t });
const dist = (a: P, b: P) => Math.hypot(a.x - b.x, a.z - b.z);

/** Closest point on the roads: segment index, position along it, the point. */
function snap(g: Graph, p: P): { seg: number; t: number; p: P } {
  let best = { seg: 0, t: 0, p: g.segs[0].a }, bd = Infinity;
  g.segs.forEach((s, i) => {
    const dx = s.b.x - s.a.x, dz = s.b.z - s.a.z, l2 = dx * dx + dz * dz;
    const t = Math.max(0, Math.min(1, ((p.x - s.a.x) * dx + (p.z - s.a.z) * dz) / l2));
    const q = lerp(s.a, s.b, t), d = dist(p, q);
    if (d < bd) { bd = d; best = { seg: i, t, p: q }; }
  });
  return best;
}

/** Route from a to b: off-road bits are straight lines, the rest follows the roads. */
function route(g: Graph, a: P, b: P): P[] {
  const sa = snap(g, a), sb = snap(g, b);
  const n = g.nodes.length, START = n, END = n + 1;
  const pts = [...g.nodes, sa.p, sb.p];
  const edges = (i: number): { to: number; d: number }[] => {
    const e = i < n ? [...g.adj[i]] : [];
    // the two temporary points hook onto the nodes around them on their segment
    for (const [id, s] of [[START, sa], [END, sb]] as const) {
      const ids = g.segs[s.seg].ids;
      let k = 1;
      while (k < ids.length - 1 && ids[k].t < s.t) k++;
      const around = [ids[k - 1].id, ids[k].id];
      if (i === id) around.forEach((to) => e.push({ to, d: dist(pts[id], pts[to]) }));
      else if (around.includes(i)) e.push({ to: id, d: dist(pts[i], pts[id]) });
    }
    if (sa.seg === sb.seg && (i === START || i === END)) e.push({ to: i === START ? END : START, d: dist(sa.p, sb.p) });
    return e;
  };
  // Dijkstra (a few dozen nodes: a simple array is enough)
  const d = new Array(n + 2).fill(Infinity), prev = new Array(n + 2).fill(-1), done = new Array(n + 2).fill(false);
  d[START] = 0;
  for (;;) {
    let u = -1;
    for (let i = 0; i < n + 2; i++) if (!done[i] && d[i] < Infinity && (u < 0 || d[i] < d[u])) u = i;
    if (u < 0 || u === END) break;
    done[u] = true;
    for (const { to, d: w } of edges(u)) if (d[u] + w < d[to]) { d[to] = d[u] + w; prev[to] = u; }
  }
  if (d[END] === Infinity || dist(a, b) < 40) return [a, b]; // close by: straight there
  const path: P[] = [];
  for (let i = END; i >= 0; i = prev[i]) path.unshift(pts[i]);
  return [a, ...path, b];
}

// ---------------------------------------------------------------- drawing

function drawStatic(): HTMLCanvasElement {
  const [bx0, bz0, bx1, bz1] = MAP.bounds;
  const cv = document.createElement('canvas');
  cv.width = Math.ceil((bx1 - bx0) * PX);
  cv.height = Math.ceil((bz1 - bz0) * PX);
  const g = cv.getContext('2d')!;
  // map space: x to the right, +Z up (north)
  g.setTransform(PX, 0, 0, -PX, -bx0 * PX, bz1 * PX);
  g.fillStyle = C.sea; g.fillRect(bx0, bz0, bx1 - bx0, bz1 - bz0);
  const rects = (list: Rect[], color: string) => {
    g.fillStyle = color;
    for (const [x0, z0, x1, z1] of list) g.fillRect(Math.min(x0, x1), Math.min(z0, z1), Math.abs(x1 - x0), Math.abs(z1 - z0));
  };
  rects(MAP.land, C.land);
  rects(MAP.sand, C.sand);
  rects(MAP.walks, C.walk);
  rects(MAP.roads, C.road);
  g.fillStyle = C.pad;
  for (const p of MAP.pads) { g.beginPath(); g.arc(p.x, p.z, p.r, 0, Math.PI * 2); g.fill(); }
  rects(MAP.wood, C.wood);
  g.lineWidth = 0.8;
  g.strokeStyle = C.buildingEdge;
  for (const [x0, z0, x1, z1] of MAP.buildings) {
    g.fillStyle = C.building;
    g.fillRect(x0, z0, x1 - x0, z1 - z0);
    g.strokeRect(x0, z0, x1 - x0, z1 - z0);
  }
  // dashed centre lines
  g.strokeStyle = '#d9dde2'; g.lineWidth = 0.25; g.setLineDash([3, 3]);
  for (const [x0, z0, x1, z1] of MAP.lanes.slice(0, 2)) { g.beginPath(); g.moveTo(x0, z0); g.lineTo(x1, z1); g.stroke(); }
  g.setLineDash([]);
  return cv;
}

function icon(g: CanvasRenderingContext2D, x: number, y: number, r: number, color: string, label: string): void {
  g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2);
  g.fillStyle = color; g.fill();
  g.lineWidth = Math.max(1.5, r * 0.18); g.strokeStyle = '#fff'; g.stroke();
  g.fillStyle = '#fff'; g.font = `700 ${Math.round(r * 1.2)}px system-ui, sans-serif`;
  g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillText(label, x, y + r * 0.06);
}

function arrow(g: CanvasRenderingContext2D, x: number, y: number, angle: number, s: number): void {
  g.save();
  g.translate(x, y); g.rotate(angle);
  g.beginPath(); g.moveTo(0, -s); g.lineTo(s * 0.72, s * 0.75); g.lineTo(0, s * 0.35); g.lineTo(-s * 0.72, s * 0.75); g.closePath();
  g.fillStyle = C.player; g.fill();
  g.lineWidth = 2; g.strokeStyle = '#0009'; g.stroke();
  g.restore();
}

function pin(g: CanvasRenderingContext2D, x: number, y: number, s: number): void {
  g.save();
  g.translate(x, y);
  g.beginPath(); g.moveTo(0, 0); g.bezierCurveTo(-s * 0.9, -s * 1.1, -s * 0.7, -s * 2.2, 0, -s * 2.2);
  g.bezierCurveTo(s * 0.7, -s * 2.2, s * 0.9, -s * 1.1, 0, 0);
  g.fillStyle = C.waypoint; g.fill(); g.lineWidth = 2; g.strokeStyle = '#fff'; g.stroke();
  g.beginPath(); g.arc(0, -s * 1.45, s * 0.35, 0, Math.PI * 2); g.fillStyle = '#fff'; g.fill();
  g.restore();
}

// ---------------------------------------------------------------- UI

export class MapUI {
  waypoint: P | null = null;
  isOpen = false;
  /** Called when the big map opens / closes (the game pauses meanwhile). */
  onToggle: (open: boolean) => void = () => {};
  private img = drawStatic();
  private graph = buildGraph(MAP.lanes);
  private path: P[] = [];
  private pathT = 0;
  private state: MapState | null = null;
  private mini: HTMLCanvasElement;
  private big: HTMLCanvasElement;
  private dist: HTMLElement;
  private toast: HTMLElement;
  private toastT = 0;
  // big map view: centre (world) and zoom (screen px per meter)
  private view = { x: 0, z: 0, zoom: 1.5 };

  constructor() {
    const $ = (id: string) => document.getElementById(id)!;
    this.mini = $('minimap') as HTMLCanvasElement;
    this.big = $('bigmap-canvas') as HTMLCanvasElement;
    this.dist = $('gps-dist');
    this.toast = $('toast');
    // open: tap / click the mini-map, or M; close: X, M or Escape
    $('minimap-wrap').addEventListener('pointerdown', (e) => { e.preventDefault(); e.stopPropagation(); this.open(); });
    $('bigmap-close').addEventListener('click', () => this.close());
    $('bigmap-clear').addEventListener('click', () => this.setWaypoint(null));
    $('bigmap-center').addEventListener('click', () => { if (this.state) { this.view.x = this.state.pos.x; this.view.z = this.state.pos.z; } this.drawBig(); });
    $('bigmap-plus').addEventListener('click', () => this.zoomAt(1.5));
    $('bigmap-minus').addEventListener('click', () => this.zoomAt(1 / 1.5));
    addEventListener('keydown', (e) => {
      if (e.code === 'KeyM' && !e.repeat) this.isOpen ? this.close() : this.open();
      else if (e.code === 'Escape' && this.isOpen) this.close();
    });
    this.bindGestures();
    addEventListener('resize', () => { if (this.isOpen) this.drawBig(); });
  }

  open(): void {
    if (this.isOpen) return;
    this.isOpen = true;
    document.exitPointerLock?.();
    document.getElementById('bigmap')!.hidden = false;
    if (this.state) { this.view.x = this.state.pos.x; this.view.z = this.state.pos.z; }
    this.onToggle(true);
    this.drawBig();
  }

  close(): void {
    if (!this.isOpen) return;
    this.isOpen = false;
    document.getElementById('bigmap')!.hidden = true;
    this.onToggle(false);
  }

  setWaypoint(p: P | null): void {
    this.waypoint = p;
    this.pathT = 0;
    this.path = [];
    if (this.state && p) this.path = route(this.graph, this.state.pos, p);
    document.getElementById('bigmap-clear')!.hidden = !p;
    if (this.isOpen) this.drawBig();
  }

  /** Every frame, with the player's position. */
  update(dt: number, s: MapState): void {
    this.state = s;
    if (this.waypoint) {
      const left = dist(s.pos, this.waypoint);
      if (left < 12) {
        this.setWaypoint(null);
        this.showToast('Tu es arrivé !');
      } else {
        this.pathT -= dt;
        if (this.pathT <= 0) { this.path = route(this.graph, s.pos, this.waypoint); this.pathT = 0.4; }
        let len = 0;
        for (let i = 1; i < this.path.length; i++) len += dist(this.path[i - 1], this.path[i]);
        const text = len >= 1000 ? `${(len / 1000).toFixed(1)} km` : `${Math.round(len / 10) * 10} m`;
        if (this.dist.textContent !== text) this.dist.textContent = text;
      }
    }
    this.dist.hidden = !this.waypoint;
    if (this.toastT > 0) { this.toastT -= dt; if (this.toastT <= 0) this.toast.hidden = true; }
    if (!this.isOpen) this.drawMini();
  }

  private showToast(text: string): void {
    this.toast.textContent = text;
    this.toast.hidden = false;
    this.toastT = 2.5;
  }

  // ------------------------------------------------------------ mini-map

  private drawMini(): void {
    const s = this.state!;
    const cv = this.mini, dpr = Math.min(2, devicePixelRatio || 1);
    const size = cv.clientWidth;
    if (!size) return;
    if (cv.width !== Math.round(size * dpr)) { cv.width = cv.height = Math.round(size * dpr); }
    const g = cv.getContext('2d')!;
    const R = size / 2;
    // the mini-map shows ~70 m around the player, more when going fast
    const scale = R / 70; // screen px per meter
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, size, size);
    g.save();
    g.beginPath(); g.arc(R, R, R, 0, Math.PI * 2); g.clip();
    g.fillStyle = C.sea; g.fillRect(0, 0, size, size);
    // world -> screen: centre on the player, camera forward up
    g.translate(R, R);
    g.rotate(-s.camYaw);
    this.drawWorld(g, s.pos, scale);
    g.restore();

    // markers stay upright: place them with the same transform by hand
    const rot = (p: P): { x: number; y: number } => {
      const dx = (p.x - s.pos.x) * scale, dy = -(p.z - s.pos.z) * scale;
      const c = Math.cos(-s.camYaw), sn = Math.sin(-s.camYaw);
      return { x: R + dx * c - dy * sn, y: R + dx * sn + dy * c };
    };
    const inside = (q: { x: number; y: number }, m: number) => Math.hypot(q.x - R, q.y - R) < R - m;
    const clampEdge = (q: { x: number; y: number }, m: number) => {
      const dx = q.x - R, dy = q.y - R, l = Math.hypot(dx, dy);
      return l < R - m ? q : { x: R + (dx / l) * (R - m), y: R + (dy / l) * (R - m) };
    };
    for (const b of s.blips) {
      const q = rot(b);
      if (!inside(q, 3)) continue;
      g.beginPath();
      g.arc(q.x, q.y, b.kind === 'person' ? 2.2 : 3.2, 0, Math.PI * 2);
      g.fillStyle = b.kind === 'enemy' ? '#ff4040' : b.kind === 'car' ? '#7fc8ff' : '#c9c9c9';
      g.fill();
    }
    for (const ic of MAP.icons) {
      const q = rot(ic);
      if (inside(q, 8)) icon(g, q.x, q.y, 7, ic.color, ic.label);
    }
    if (this.waypoint) {
      const q = clampEdge(rot(this.waypoint), 5);
      pin(g, q.x, q.y, 6);
    }
    arrow(g, R, R, s.heading - s.camYaw, 7);
    // north marker on the rim
    const n = clampEdge(rot({ x: s.pos.x, z: s.pos.z + 1e5 }), 9);
    g.beginPath(); g.arc(n.x, n.y, 8, 0, Math.PI * 2); g.fillStyle = '#000b'; g.fill();
    g.fillStyle = '#fff'; g.font = '700 10px system-ui, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText('N', n.x, n.y + 0.5);
  }

  /** Static map + GPS route, in a context whose origin is the given world point. */
  private drawWorld(g: CanvasRenderingContext2D, center: P, scale: number): void {
    const [bx0, , , bz1] = MAP.bounds;
    g.save();
    g.scale(scale / PX, scale / PX);
    g.translate((bx0 - center.x) * PX, (center.z - bz1) * PX);
    g.imageSmoothingEnabled = true;
    g.drawImage(this.img, 0, 0);
    g.restore();
    if (this.waypoint && this.path.length > 1) {
      g.save();
      g.beginPath();
      this.path.forEach((p, i) => {
        const x = (p.x - center.x) * scale, y = -(p.z - center.z) * scale;
        i ? g.lineTo(x, y) : g.moveTo(x, y);
      });
      g.lineJoin = 'round'; g.lineCap = 'round';
      g.strokeStyle = '#2a0b40'; g.lineWidth = Math.max(5, scale * 4); g.stroke();
      g.strokeStyle = C.route; g.lineWidth = Math.max(3, scale * 2.6); g.stroke();
      g.restore();
    }
  }

  // ------------------------------------------------------------ big map

  private toScreen(p: P): { x: number; y: number } {
    const w = this.big.clientWidth, h = this.big.clientHeight;
    return { x: w / 2 + (p.x - this.view.x) * this.view.zoom, y: h / 2 - (p.z - this.view.z) * this.view.zoom };
  }

  private toWorld(x: number, y: number): P {
    const w = this.big.clientWidth, h = this.big.clientHeight;
    return { x: this.view.x + (x - w / 2) / this.view.zoom, z: this.view.z - (y - h / 2) / this.view.zoom };
  }

  private zoomAt(f: number, sx?: number, sy?: number): void {
    const w = this.big.clientWidth, h = this.big.clientHeight;
    const before = this.toWorld(sx ?? w / 2, sy ?? h / 2);
    this.view.zoom = Math.max(0.3, Math.min(8, this.view.zoom * f));
    const after = this.toWorld(sx ?? w / 2, sy ?? h / 2);
    this.view.x += before.x - after.x;
    this.view.z += before.z - after.z;
    this.drawBig();
  }

  private drawBig(): void {
    const cv = this.big, dpr = Math.min(2, devicePixelRatio || 1);
    const w = cv.clientWidth, h = cv.clientHeight;
    if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) { cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); }
    const g = cv.getContext('2d')!;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.fillStyle = C.sea; g.fillRect(0, 0, w, h);
    // keep the view on the map
    const [bx0, bz0, bx1, bz1] = MAP.bounds;
    this.view.x = Math.max(bx0, Math.min(bx1, this.view.x));
    this.view.z = Math.max(bz0, Math.min(bz1, this.view.z));
    g.save();
    g.translate(w / 2, h / 2);
    this.drawWorld(g, this.view, this.view.zoom);
    g.restore();
    const r = Math.max(9, Math.min(14, this.view.zoom * 5));
    for (const ic of MAP.icons) {
      const q = this.toScreen(ic);
      icon(g, q.x, q.y, r, ic.color, ic.label);
      if (this.view.zoom > 1.2) {
        g.font = '600 12px system-ui, sans-serif'; g.fillStyle = '#fff'; g.textAlign = 'center'; g.textBaseline = 'top';
        g.lineWidth = 3; g.strokeStyle = '#000a'; g.strokeText(ic.name, q.x, q.y + r + 3); g.fillText(ic.name, q.x, q.y + r + 3);
      }
    }
    if (this.waypoint) { const q = this.toScreen(this.waypoint); pin(g, q.x, q.y, 11); }
    if (this.state) { const q = this.toScreen(this.state.pos); arrow(g, q.x, q.y, this.state.heading, 11); }
  }

  /** One finger: drag the map, a short tap drops / removes the waypoint. Two fingers: pinch zoom. */
  private bindGestures(): void {
    const cv = this.big;
    const pts = new Map<number, { x: number; y: number }>();
    let moved = 0, pinch = 0;
    cv.addEventListener('pointerdown', (e) => {
      cv.setPointerCapture(e.pointerId);
      pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pts.size === 1) moved = 0;
      if (pts.size === 2) { const [a, b] = [...pts.values()]; pinch = Math.hypot(a.x - b.x, a.y - b.y); moved = 99; }
    });
    cv.addEventListener('pointermove', (e) => {
      const p = pts.get(e.pointerId);
      if (!p) return;
      const dx = e.clientX - p.x, dy = e.clientY - p.y;
      p.x = e.clientX; p.y = e.clientY;
      if (pts.size === 1) {
        moved += Math.abs(dx) + Math.abs(dy);
        if (moved > 8) { this.view.x -= dx / this.view.zoom; this.view.z += dy / this.view.zoom; this.drawBig(); }
      } else if (pts.size === 2) {
        const [a, b] = [...pts.values()];
        const d = Math.hypot(a.x - b.x, a.y - b.y);
        const r = cv.getBoundingClientRect();
        if (pinch > 0) this.zoomAt(d / pinch, (a.x + b.x) / 2 - r.left, (a.y + b.y) / 2 - r.top);
        pinch = d;
      }
    });
    const end = (e: PointerEvent) => {
      if (!pts.has(e.pointerId)) return;
      pts.delete(e.pointerId);
      if (pts.size === 0 && moved <= 8 && e.type === 'pointerup') {
        const r = cv.getBoundingClientRect();
        const p = this.toWorld(e.clientX - r.left, e.clientY - r.top);
        // tapping the waypoint again removes it
        if (this.waypoint) {
          const q = this.toScreen(this.waypoint);
          if (Math.hypot(q.x - (e.clientX - r.left), q.y - 11 - (e.clientY - r.top)) < 22) return this.setWaypoint(null);
        }
        this.setWaypoint(p);
      }
      if (pts.size < 2) pinch = 0;
    };
    cv.addEventListener('pointerup', end);
    cv.addEventListener('pointercancel', end);
    cv.addEventListener('wheel', (e) => {
      e.preventDefault();
      const r = cv.getBoundingClientRect();
      this.zoomAt(e.deltaY < 0 ? 1.2 : 1 / 1.2, e.clientX - r.left, e.clientY - r.top);
    }, { passive: false });
  }
}
