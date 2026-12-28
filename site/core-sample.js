// The core sample: a column of rock in 3D, where each layer carries a piece of data.
// It is drawn by the graphics card (WebGL), without any library. As long as nothing moves,
// nothing is redrawn: the page costs nothing at rest.
import { COLORS, PATTERNS, animationLoop, clamp, calm, el, approach, svg } from "./tools.js";

const SIDES = 72; // sides of the cylinder
const FLOATS = 13; // numbers sent to the graphics card for each layer
const GAP = 1.42; // where the labels start, in radii from the center

const VERTEX = `#version 300 es
in vec3 corner;    // angle, height (0 at the bottom, 1 at the top), radius (0 at the center, 1 at the edge)
in float lid; // 1 for the lid, 0 for the side
in vec4 place;   // bottom, top, offset, size
in vec4 slope;   // tilt and direction of the bottom face, then of the top one
in vec4 rock;   // color, then number of the pattern
in float grain;  // shift of the pattern
uniform vec4 frame;  // scale and position in the picture
uniform vec2 view; // rotation, tilt
out vec3 color; out vec3 normal; out vec2 surface; out vec2 edges; out float radius; out float side;
flat out int pattern; flat out float onLid;
void main() {
  float a = corner.x + view.x;
  float bottom = place.x + slope.x * sin(corner.x + slope.y) * corner.z;
  float top = place.y + slope.z * sin(corner.x + slope.w) * corner.z;
  float y = mix(bottom, top, corner.y);
  vec3 p = vec3(cos(a) * corner.z * place.w + place.z, y, sin(a) * corner.z * place.w);
  normal = vec3(cos(a), 0., sin(a));
  surface = lid > .5 ? vec2(cos(corner.x), sin(corner.x)) * corner.z : vec2(corner.x, y);
  surface += vec2(grain * 1.7, lid > .5 ? 0. : -place.x);
  edges = vec2(y - bottom, top - y);
  radius = corner.z;
  side = 1. - abs(cos(a));
  color = rock.rgb; pattern = int(rock.a + .5); onLid = lid;
  float c = cos(view.y), s = sin(view.y);
  gl_Position = vec4((p.x * frame.x + frame.z), (p.y * c - p.z * s) * frame.y + frame.w, -(p.y * s + p.z * c) * .05, 1.);
}`;

const FRAGMENT = `#version 300 es
precision highp float;
in vec3 color; in vec3 normal; in vec2 surface; in vec2 edges; in float radius; in float side;
flat in int pattern; flat in float onLid;
uniform vec3 ink;
uniform vec3 measure; // size of a pixel, thickness of the lines in pixels, size of the pattern
out vec4 pixel;

float line(float d, float width) { float f = fwidth(d) + 1e-5; return 1. - smoothstep(width - f, width + f, d); }

// The patterns of geological maps
float hatch(vec2 p) {
  float w = .045;
  if (pattern == 1) { // shale: small dashes
    float r = floor(p.y * 3.); vec2 q = vec2(fract(p.x * 1.5 + mod(r, 2.) * .5) - .5, fract(p.y * 3.) - .5);
    return line(abs(q.y), w * 1.5) * line(abs(q.x), .3);
  }
  if (pattern == 2) { // limestone: bricks
    float r = floor(p.y * 2.2); vec2 q = vec2(abs(fract(p.x * 1.15 + mod(r, 2.) * .5) - .5), abs(fract(p.y * 2.2) - .5));
    return max(line(.5 - q.y, w * .9), line(.5 - q.x, w * .5));
  }
  if (pattern == 3) { // sandstone: dots
    float r = floor(p.y * 3.4); vec2 q = vec2(fract(p.x * 3. + mod(r, 2.) * .5) - .5, fract(p.y * 3.4) - .5);
    return line(length(q), .13);
  }
  if (pattern == 4) { // granite: small crosses
    float r = floor(p.y * 2.4); vec2 q = abs(vec2(fract(p.x * 1.9 + mod(r, 2.) * .5) - .5, fract(p.y * 2.4) - .5));
    return max(line(q.y, w) * line(q.x, .17), line(q.x, w * .9) * line(q.y, .2));
  }
  if (pattern == 5) { // breccia: triangles
    float r = floor(p.y * 2.3); vec2 q = vec2(fract(p.x * 2. + mod(r, 2.) * .5) - .5, fract(p.y * 2.3) - .5);
    return line(abs(max(abs(q.x) * .87 + q.y * .5, -q.y) - .19), w * .9);
  }
  if (pattern == 6) return line(abs(fract(p.y * 2.7 + .17 * sin(p.x * 9.)) - .5), .06); // marl: waves
  if (pattern == 7) { // salt: cubes
    vec2 q = abs(vec2(fract(p.x * 2.1) - .5, fract(p.y * 2.3) - .5));
    return line(abs(max(q.x, q.y) - .25), w * .9);
  }
  return 0.;
}

void main() {
  vec3 tint = color;
  float px = measure.x, outline;
  if (onLid > .5) {
    tint = mix(tint, vec3(1.), .16);
    tint = mix(tint, ink, hatch(surface * measure.z) * .42);
    outline = 1. - smoothstep(measure.y - .5, measure.y + .8, (1. - radius) / (fwidth(radius) + 1e-6));
  } else {
    float shade = smoothstep(.02, -.02, dot(normal, normalize(vec3(-.62, 0., .78))) - .52);
    tint *= mix(1., .74, shade);
    // Seen from the side, the patterns pack together: we fade them out before they turn gray
    tint = mix(tint, ink, hatch(surface * measure.z) * .62 * smoothstep(.012, .11, side));
    outline = 1. - smoothstep(measure.y - .5, measure.y + .5, min(min(edges.x, edges.y), side) / px);
  }
  pixel = vec4(mix(tint, ink, outline), 1.);
}`;

/** The base cylinder: its side, then its lid. All the layers share these points. */
function cylinder() {
  const points = [];
  for (let i = 0; i < SIDES; i++) {
    const [a, b] = [i, i + 1].map((n) => (n / SIDES) * 2 * Math.PI);
    points.push(a, 0, 1, 0, b, 0, 1, 0, b, 1, 1, 0, a, 0, 1, 0, b, 1, 1, 0, a, 1, 1, 0);
    points.push(a, 1, 0, 1, a, 1, 1, 1, b, 1, 1, 1);
  }
  return new Float32Array(points);
}

async function prepare(canvas) {
  const gl = canvas.getContext("webgl2", { antialias: true, alpha: true });
  if (!gl) return null;
  const parallel = gl.getExtension("KHR_parallel_shader_compile");
  const program = gl.createProgram();
  for (const [kind, code] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]]) {
    const shader = gl.createShader(kind);
    gl.shaderSource(shader, code);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
  }
  gl.linkProgram(program);
  // Compiling happens on the side: asking for the result too early would freeze the page
  while (parallel && !gl.getProgramParameter(program, parallel.COMPLETION_STATUS_KHR)) await new Promise(requestAnimationFrame);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return null;
  gl.useProgram(program);
  const bind = (name, size, step, start, perLayer) => {
    const place = gl.getAttribLocation(program, name);
    gl.enableVertexAttribArray(place);
    gl.vertexAttribPointer(place, size, gl.FLOAT, false, step * 4, start * 4);
    gl.vertexAttribDivisor(place, perLayer ? 1 : 0);
  };
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, cylinder(), gl.STATIC_DRAW);
  bind("corner", 3, 4, 0);
  bind("lid", 1, 4, 3);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  [["place", 4, 0], ["slope", 4, 4], ["rock", 4, 8], ["grain", 1, 12]].forEach(([name, size, start]) => bind(name, size, FLOATS, start, true));
  gl.enable(gl.DEPTH_TEST);
  // A first, invisible layer: the graphics card finishes warming up here, not in the middle of a scroll
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(FLOATS), gl.DYNAMIC_DRAW);
  gl.drawArraysInstanced(gl.TRIANGLES, 0, 3, 1);
  const uniforms = Object.fromEntries(["frame", "view", "ink", "measure"].map((name) => [name, gl.getUniformLocation(program, name)]));
  return { gl, uniforms };
}

/** A CSS color, variables and dark mode included, as three numbers between 0 and 1. */
function readColor(color, element) {
  element.style.color = color;
  return getComputedStyle(element).color.match(/[\d.]+/g).slice(0, 3).map((n) => n / 255);
}

/** Always the same randomness for the same layer: it keeps its shape from one visit to the next. */
function seededRandom(text) {
  let n = 2166136261;
  for (const letter of String(text)) n = Math.imul(n ^ letter.charCodeAt(0), 16777619);
  return () => { n = Math.imul(n ^ (n >>> 15), 2246822519); n ^= n >>> 13; return (n >>> 0) / 4294967296; };
}

/** The label of a layer: a figure, then what it means. */
export const label = (figure, text, link) => el(link ? "a" : "div", link ? { href: link } : {}, el("strong", {}, figure), el("span", {}, text));

/**
 * Puts a core sample in `container`.
 * show([{ key, crypto, thickness, shade, label }]): the layers, from bottom to top.
 * The same key keeps its layer from one call to the next: it grows or moves instead of disappearing.
 * onLayer(key or null, x, y): the mouse passes over a layer. onChoice(key): click.
 * height and radius: shares of the container. stroke: the thickness of the outlines.
 */
export function createCore(container, { onLayer = () => {}, onChoice, height = .9, radius = .27, tilt = .36, folds = 1, patternScale = 1, stroke = 1 } = {}) {
  const canvas = el("canvas", { "aria-hidden": "true" });
  const lines = svg("svg", { class: "guides", "aria-hidden": "true" });
  const labels = el("div", { class: "core-labels" });
  container.replaceChildren(canvas, lines, labels);
  let drawing; // nothing while the graphics card is getting ready, null if there is none

  const layers = new Map(); // key -> layer
  let order = [];
  const view = { w: 0, h: 0, scale: 1, x: 0, y: 0, pixelRatio: 1 };
  let goalYaw = -.5, hovered = null, chosen = null, ink, buffer = new Float32Array(FLOATS * 64);
  const pose = { yaw: goalYaw };

  // --- Movement: each value glides to its goal, then everything stops --------------------------
  let visible = false;
  const restart = animationLoop((dt) => {
    if (drawing === undefined) return false;
    const moving = advance(dt);
    draw();
    return moving && visible;
  });
  const ask = () => { if (visible) restart(); };

  function advance(dt) {
    let moving = false;
    const glide = (object, key, goal, speed) => {
      const gap = goal - object[key];
      if (!gap) return;
      if (calm || Math.abs(gap) < 4e-4) object[key] = goal;
      else { object[key] = approach(object[key], goal, speed, dt); moving = true; }
    };
    for (const layer of layers.values()) {
      if (layer.delay > 0) { layer.delay -= dt; moving = true; continue; }
      glide(layer, "bottom", layer.goalBottom, 9);
      glide(layer, "top", layer.goalTop, 9);
      glide(layer, "size", layer.leaving ? 0 : 1, 9);
      glide(layer, "offset", layer.key === (hovered ?? chosen) ? .3 : 0, 10);
      if (layer.leaving && !layer.size) layers.delete(layer.key);
    }
    glide(pose, "yaw", goalYaw, 5);
    glide(view, "x", view.goalX, 9);
    glide(view, "scale", view.goalScale, 9);
    return moving;
  }

  // --- Drawing ------------------------------------------------------------------------------------
  function draw() {
    if (drawing === undefined) return;
    const list = [...layers.values()].filter((layer) => layer.size > .001 && layer.delay <= 0);
    placeLabels();
    if (!drawing) return drawFlat(list);
    const { gl, uniforms } = drawing;
    if (buffer.length < list.length * FLOATS) buffer = new Float32Array(list.length * FLOATS * 2);
    list.forEach((layer, i) => buffer.set([layer.bottom, layer.top, layer.offset, layer.size, layer.slopeBottom, layer.directionBottom, layer.slopeTop, layer.directionTop, ...layer.tint, PATTERNS[layer.crypto], layer.grain], i * FLOATS));
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.bufferData(gl.ARRAY_BUFFER, buffer.subarray(0, list.length * FLOATS), gl.DYNAMIC_DRAW);
    gl.uniform4f(uniforms.frame, 2 * view.scale / view.w, 2 * view.scale / view.h, 2 * view.x / view.w - 1, 1 - 2 * view.y / view.h);
    gl.uniform2f(uniforms.view, pose.yaw, tilt);
    gl.uniform3fv(uniforms.ink, ink);
    gl.uniform3f(uniforms.measure, 1 / (view.scale * view.pixelRatio), stroke * view.pixelRatio, 3.2 / patternScale);
    gl.drawArraysInstanced(gl.TRIANGLES, 0, SIDES * 9, list.length);
  }

  /** Without a graphics card: the same layers, as rectangles. */
  function drawFlat(list) {
    canvas.hidden = true;
    container.querySelectorAll("i").forEach((i) => i.remove());
    container.append(...list.map((layer) => el("i", {
      "data-crypto": layer.crypto,
      style: `left:${view.x - view.scale}px;width:${2 * view.scale}px;top:${view.y - layer.top * view.scale}px;height:${(layer.top - layer.bottom) * view.scale}px`,
    })));
  }

  // --- Labels: tied to their layer by a line, never overlapping ---------------------------------------
  function placeLabels() {
    const labelled = order.filter((layer) => layer.label && !layer.leaving);
    if (!labelled.length) return;
    const lean = Math.cos(tilt);
    const middle = (layer) => view.y - ((layer.bottom + layer.top) / 2) * lean * view.scale;
    const spots = labelled.map((layer) => ({ layer, y: middle(layer), h: layer.labelHeight ||= layer.label.offsetHeight })).sort((a, b) => a.y - b.y);
    let bottom = -Infinity;
    for (const p of spots) { p.top = Math.max(p.y - p.h / 2, bottom); bottom = p.top + p.h; }
    let limit = view.h;
    for (const p of [...spots].reverse()) { p.top = Math.min(p.top, limit - p.h); limit = p.top; }
    const x = view.x + view.scale * GAP;
    for (const { layer, y, top, h } of spots) {
      const shown = layer.delay > 0 ? 0 : layer.size;
      layer.label.style.transform = `translate(${x}px, ${top}px)`;
      layer.label.style.opacity = layer.stroke.style.opacity = shown > .6 ? 1 : 0;
      const edge = view.x + view.scale * (1 + layer.offset);
      const target = top + h / 2;
      layer.stroke.setAttribute("d", `M${edge} ${y}H${edge + 9}L${x - 14} ${target}H${x - 5}`);
    }
  }

  function attach(layer, label) {
    Object.assign(layer, { label, stroke: svg("path"), labelHeight: 0 });
    label.addEventListener("pointerenter", () => hover(layer.key));
    label.addEventListener("pointerleave", () => hover(null));
    labels.append(label);
    lines.append(layer.stroke);
  }
  function detach(layer) {
    layer.label?.remove();
    layer.stroke?.remove();
    layer.label = layer.stroke = null;
  }

  // --- Mouse ------------------------------------------------------------------------------------------
  /** The layer under the mouse: we cast a ray, and keep the first layer it hits. */
  function aim(e) {
    const frame = canvas.getBoundingClientRect();
    const X = (e.clientX - frame.left - view.x) / view.scale, Y = (view.y - (e.clientY - frame.top)) / view.scale;
    const [cos, sin] = [Math.cos(tilt), Math.sin(tilt)];
    let hit = null, front = -Infinity;
    for (const layer of order) {
      const x = X - layer.offset;
      if (Math.abs(x) > 1 || layer.leaving) continue;
      const z = Math.sqrt(1 - x * x);
      const side = (Y + z * sin) / cos; // height of the hit on the side
      if (side >= layer.bottom && side <= layer.top) { const p = side * sin + z * cos; if (p > front) [front, hit] = [p, layer]; }
      const topZ = (layer.top * cos - Y) / sin; // point of the hit on the lid
      if (x * x + topZ * topZ <= 1) { const p = layer.top * sin + topZ * cos; if (p > front) [front, hit] = [p, layer]; }
    }
    return hit;
  }
  const hover = (key, x, y) => {
    if (key !== hovered) { hovered = key; canvas.style.cursor = key === null ? "" : "pointer"; ask(); }
    onLayer(key, x, y);
  };
  let dragX = null, path = 0;
  canvas.addEventListener("pointermove", (e) => {
    if (dragX !== null) {
      path += Math.abs(e.clientX - dragX);
      goalYaw += (e.clientX - dragX) * .012;
      dragX = e.clientX;
      ask();
    }
    hover(aim(e)?.key ?? null, e.clientX, e.clientY);
  });
  canvas.addEventListener("pointerdown", (e) => { dragX = e.clientX; path = 0; });
  addEventListener("pointerup", () => { dragX = null; });
  canvas.addEventListener("pointerleave", () => hover(null));
  canvas.addEventListener("click", (e) => {
    const layer = aim(e);
    if (layer && path < 6) onChoice?.(layer.key); // beyond that, the core was being turned
  });

  // --- Size and colors -----------------------------------------------------------------------------------
  function resize() {
    const { clientWidth: w, clientHeight: h } = container;
    if (!w || !h) return;
    Object.assign(view, { w, h, pixelRatio: Math.min(devicePixelRatio, 2) });
    canvas.width = Math.round(w * view.pixelRatio);
    canvas.height = Math.round(h * view.pixelRatio);
    view.y = h / 2;
    lines.setAttribute("viewBox", `0 0 ${w} ${h}`);
    for (const layer of layers.values()) layer.labelHeight = 0;
    reorder();
    Object.assign(view, { x: view.goalX, scale: view.goalScale });
    for (const layer of layers.values()) if (!layer.fresh) Object.assign(layer, { bottom: layer.goalBottom, top: layer.goalTop });
    if (visible) draw();
    ask();
  }
  const paint = (layer) => { layer.tint = readColor(COLORS[layer.crypto], canvas).map((n) => clamp(n * layer.shade, 0, 1)); };
  function applyColors() {
    ink = readColor("var(--rock-line)", canvas);
    layers.forEach(paint);
    ask();
  }

  /** Stacks the layers: their total thickness always fills the same height. */
  function reorder() {
    // The core and its labels fit in the width, and the whole is centered
    const text = Math.max(0, ...order.map((layer) => layer.label?.offsetWidth ?? 0));
    view.goalScale = Math.min(view.w * radius, view.h * .32, text ? (view.w - text) / (1 + GAP) : Infinity);
    view.goalX = (view.w - text - (text ? GAP - 1 : 0) * view.goalScale) / 2;
    const lean = Math.cos(tilt);
    const available = Math.max(.5, (view.h * height / view.goalScale - 2 * Math.sin(tilt)) / lean);
    const total = order.reduce((sum, layer) => sum + layer.thickness, 0) || 1;
    let y = -available / 2;
    order.forEach((layer, i) => {
      const thickness = (layer.thickness / total) * available;
      const following = (order[i + 1]?.thickness / total) * available || thickness;
      layer.goalBottom = y;
      layer.goalTop = y += thickness;
      // The boundary between two layers leans a little, less when they are thin
      layer.slopeBottom = order[i - 1]?.slopeTop ?? 0;
      layer.directionBottom = order[i - 1]?.directionTop ?? 0;
      layer.slopeTop = i === order.length - 1 ? 0 : Math.min(.09, thickness * .3, following * .3) * folds * layer.fold;
      layer.directionTop = layer.direction;
    });
  }

  async function connect() {
    drawing = undefined;
    drawing = await prepare(canvas);
    ask();
  }

  connect();
  new ResizeObserver(resize).observe(container);
  document.fonts.addEventListener("loadingdone", resize); // once the font has arrived, the labels change width
  new IntersectionObserver(([e]) => { visible = e.isIntersecting; ask(); }).observe(container);
  addEventListener("theme", applyColors);
  applyColors();
  // A game can take the graphics card away from the page for a moment: we redraw as soon as it comes back
  canvas.addEventListener("webglcontextlost", (e) => e.preventDefault());
  canvas.addEventListener("webglcontextrestored", connect);

  return {
    show(data) {
      const first = !layers.size;
      const wanted = new Set(data.map((d) => d.key));
      for (const layer of layers.values()) {
        if (wanted.has(layer.key)) continue;
        layer.leaving = true;
        detach(layer);
      }
      order = data.map((d, i) => {
        let layer = layers.get(d.key);
        if (!layer || layer.leaving) {
          const random = seededRandom(d.key);
          layer = { key: d.key, crypto: d.crypto, size: 1, offset: 0, fresh: true, delay: first && !calm ? .12 + i * Math.min(.13, 1.1 / data.length) : 0,
            shade: 1 + (random() - .5) * (d.shade ?? 0), fold: .4 + random() * .6, direction: random() * 6.28, grain: random() };
          layers.set(d.key, layer);
          paint(layer);
        }
        layer.thickness = d.thickness;
        if (layer.label?.textContent !== d.label?.textContent) {
          detach(layer);
          if (d.label) attach(layer, d.label);
        }
        return layer;
      });
      if (!view.w) resize(); else reorder();
      for (const layer of order) {
        if (!layer.fresh) continue;
        // A new layer falls from above
        const drop = calm ? 0 : 2.6;
        Object.assign(layer, { bottom: layer.goalBottom + drop, top: layer.goalTop + drop, fresh: false });
      }
      ask();
    },
    select(key) { chosen = key; ask(); },
    turn(angle) { goalYaw = angle; ask(); },
  };
}
