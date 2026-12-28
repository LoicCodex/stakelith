// The charts: curves filled with rock, and the map of the validators.
import { t } from "./language.js";
import { animationLoop, clamp, hideTooltip, calm, el, showTooltip, approach, svg, table } from "./tools.js";

// --- Shared calculations ----------------------------------------------------------------

/** Round steps between 0 and max: 0, 20, 40, 60... */
function roundSteps(max) {
  const raw = max / 4;
  const magnitude = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 5, 10].map((m) => m * magnitude).find((p) => p >= raw);
  const values = [];
  for (let i = 0; i * step < max + step; i++) values.push(i * step);
  return values;
}

/**
 * A smooth curve that goes through every point, without ever inventing a bump or a dip
 * (monotone cubic interpolation). Returns a function x -> y.
 */
function smoothCurve(points) {
  const slopes = points.slice(1).map(([x, y], i) => (y - points[i][1]) / (x - points[i][0]));
  const tangents = points.map((_, i) => {
    const [a, b] = [slopes[i - 1] ?? slopes[i], slopes[i] ?? slopes[i - 1]];
    return a * b > 0 ? (2 * a * b) / (a + b) : 0;
  });
  let i = 0;
  return (x) => {
    while (i > 0 && x < points[i][0]) i--;
    while (i < points.length - 2 && x > points[i + 1][0]) i++;
    const [[x0, y0], [x1, y1]] = [points[i], points[i + 1]];
    const width = x1 - x0;
    const t = clamp((x - x0) / width, 0, 1);
    const [t2, t3] = [t * t, t * t * t];
    return y0 * (2 * t3 - 3 * t2 + 1) + y1 * (3 * t2 - 2 * t3)
      + width * (tangents[i] * (t3 - 2 * t2 + t) + tangents[i + 1] * (t3 - t2));
  };
}

/** Puts each series on top of the following ones. `values` keeps its real figures, `points` becomes its top. */
function stack(series, xs) {
  return series.map((s, i) => ({
    ...s, values: s.points,
    points: xs.map((x) => [x, series.slice(i).reduce((sum, t) => sum + (valueAt(t.points, x) ?? 0), 0)]),
  }));
}

/** Last known value at date x, or null if the series has not started. */
function valueAt(points, x) {
  let value = null;
  for (const [px, py] of points) {
    if (px > x) break;
    value = py;
  }
  return value;
}

// --- Curves -------------------------------------------------------------------------------

const SEGMENTS = 180; // enough for the eye to see a curve
const MARGIN = { top: 18, right: 16, bottom: 32, left: 84 };
let chartCount = 0;

/** The rock of a crypto, to fill a curve: the color and the pattern from the style sheet. */
function rock(id, crypto) {
  const fill = svg("pattern", { id, "data-crypto": crypto, patternUnits: "userSpaceOnUse" });
  document.body.append(fill); // it has to be in the page for its style to be read
  const url = getComputedStyle(fill).getPropertyValue("--pattern").trim().slice(5, -2);
  const [width, height] = ["width", "height"].map((side) => url.match(`${side}='(\\d+)'`)[1]);
  fill.setAttribute("width", width);
  fill.setAttribute("height", height);
  fill.append(svg("rect", { width, height, fill: "var(--color)" }), svg("image", { href: url, width, height }));
  return fill;
}

/**
 * Prepares a chart, then `show(series)` as many times as needed.
 * series: [{name, crypto, points: [[x, y], ...], guide}], with points sorted by x.
 * A `guide` is a plain dotted line, without rock below.
 * With `stacked`, the series sit on top of one another, the first one at the top:
 * the very top is the total.
 *
 * The drawing remembers what it shows. When the data changes, each point of the curve
 * glides to its new place, and the scale follows: nothing jumps.
 */
export function createChart(container, { title, formatX, formatY, formatAxis = formatY, stepsX, maskable = false, stacked = false, height = 340 }) {
  const index = ++chartCount;
  const legend = el("div", { class: "legend" });
  const drawing = svg("svg", { height, role: "img", tabindex: 0 });
  const empty = el("p", { class: "note" }, t`Not enough data for this period yet. It takes at least two rewards and the price of the crypto.`);
  const figures = el("div", { class: "scrollable" });
  const details = el("details", {}, el("summary", {}, t`See the numbers`), figures);
  container.replaceChildren(el("div", { class: "chart" }, legend, empty, drawing, details));

  const layers = { rocks: svg("defs"), areas: svg("g"), grid: svg("g"), dates: svg("g"), traces: svg("g"), overlay: svg("g") };
  const crosshair = svg("line", { class: "crosshair", y1: MARGIN.top, y2: height - MARGIN.bottom });
  layers.overlay.append(crosshair);
  layers.overlay.style.opacity = 0;
  drawing.append(...Object.values(layers));

  let all = []; // the curves of the legend
  const switchedOff = new Set(); // the ones hidden by clicking their name
  let target = null; // what has to be shown
  const view = { xMin: 0, xMax: 1, max: 1, traces: new Map(), marks: new Map(), dates: new Map() }; // what we see
  let width = 0, age = 0, active = null;

  const X = (share) => MARGIN.left + share * (width - MARGIN.left - MARGIN.right);
  const Y = (y) => height - MARGIN.bottom - (y / view.max) * (height - MARGIN.top - MARGIN.bottom);
  const shareOf = (x) => (x - view.xMin) / (view.xMax - view.xMin);

  function createTrace({ start, end }) {
    const trace = {
      start, end, y: new Float64Array(SEGMENTS + 1), strength: 0,
      area: svg("path"), stroke: svg("path", { class: "stroke" }),
      tip: svg("circle", { class: "tip", r: 4.5 }), point: svg("circle", { class: "tip", r: 5.5 }),
    };
    trace.group = svg("g", {}, trace.stroke, trace.tip);
    layers.traces.append(trace.group);
    layers.overlay.append(trace.point);
    return trace;
  }

  /** Gives a curve the rock of its crypto. */
  function applyRock({ area, group, point }, { crypto, guide }) {
    const id = `rock-${index}-${crypto}`;
    if (!guide && !layers.rocks.querySelector(`#${id}`)) layers.rocks.append(rock(id, crypto));
    area.setAttribute("fill", guide ? "none" : `url(#${id})`);
    group.setAttribute("class", guide ? "guide" : "");
    for (const element of [group, point]) element.dataset.crypto = crypto;
  }

  /** The ticks glide with the scale. Those no longer needed fade away. */
  function put(known, wanted, group, create, move, dt) {
    for (const v of wanted) if (!known.has(v)) known.set(v, { strength: age ? 0 : 1, element: group.appendChild(create(v)) });
    let done = true;
    for (const [v, mark] of known) {
      const goal = wanted.includes(v) ? 1 : 0;
      mark.strength = Math.abs(mark.strength - goal) < .01 ? goal : approach(mark.strength, goal, 9, dt);
      if (mark.strength !== goal) done = false;
      if (!mark.strength && !goal) { mark.element.remove(); known.delete(v); continue; }
      mark.element.style.opacity = mark.strength;
      move(mark.element, v);
    }
    return done;
  }

  const restart = animationLoop((dt) => {
    let done = true;
    const glide = (value, goal, speed = 7) => {
      if (calm || Math.abs(value - goal) <= Math.abs(goal) * 5e-4 + 1e-12) return goal;
      done = false;
      return approach(value, goal, speed, dt);
    };
    for (const key of ["xMin", "xMax", "max"]) view[key] = glide(view[key], target[key]);
    // Dates are big numbers: we settle the end of the movement on the width of the axis
    if (Math.abs(view.xMin - target.xMin) + Math.abs(view.xMax - target.xMax) < (target.xMax - target.xMin) * 1e-3) {
      [view.xMin, view.xMax] = [target.xMin, target.xMax];
    } else done = false;

    for (const [name, trace] of view.traces) {
      const goal = target.traces.get(name);
      trace.strength = glide(trace.strength, goal ? 1 : 0, 9);
      if (!goal && trace.strength < .01) {
        for (const element of [trace.area, trace.group, trace.point]) element.remove();
        view.traces.delete(name);
        continue;
      }
      if (goal) {
        trace.start = glide(trace.start, goal.start);
        trace.end = glide(trace.end, goal.end);
        for (let i = 0; i <= SEGMENTS; i++) {
          // The first time it is shown, the curve rises from left to right
          if (calm || age >= (i / SEGMENTS) * .5) trace.y[i] = glide(trace.y[i], goal.y[i]);
          else done = false;
        }
      }
      draw(trace);
    }
    age += dt;
    const createMark = (y) => svg("g", {}, svg("line", { class: "grid" }), svg("text", { class: maskable ? "amount" : null, "text-anchor": "end" }, formatAxis(y)));
    const moveTick = (g, y) => {
      const [line, text] = g.children;
      line.setAttribute("x1", MARGIN.left);
      line.setAttribute("x2", width - MARGIN.right);
      text.setAttribute("x", MARGIN.left - 12);
      text.setAttribute("y", 4);
      g.setAttribute("transform", `translate(0 ${Y(y).toFixed(1)})`);
      // Above the frame, the tick is on its way out
      g.style.visibility = Y(y) < MARGIN.top - 12 ? "hidden" : "visible";
    };
    const moveDate = (text, x) => {
      const place = X(shareOf(x));
      text.setAttribute("x", place.toFixed(1));
      text.setAttribute("y", height - 8);
      text.style.visibility = place < MARGIN.left + 14 || place > width - MARGIN.right - 20 ? "hidden" : "visible";
    };
    const marksDone = put(view.marks, target.marks, layers.grid, createMark, moveTick, calm ? 9 : dt);
    const datesDone = put(view.dates, target.dates, layers.dates, (x) => svg("text", { "text-anchor": "middle" }, formatX(x)), moveDate, calm ? 9 : dt);
    if (active !== null) aim(active);
    return !(done && marksDone && datesDone);
  });

  function draw(trace) {
    let line = "";
    for (let i = 0; i <= SEGMENTS; i++) {
      const x = X(trace.start + ((trace.end - trace.start) * i) / SEGMENTS);
      line += `${i ? "L" : "M"}${x.toFixed(1)} ${Y(trace.y[i]).toFixed(1)}`;
    }
    trace.group.style.opacity = trace.area.style.opacity = trace.strength;
    trace.stroke.setAttribute("d", line);
    trace.area.setAttribute("d", `${line}L${X(trace.end).toFixed(1)} ${Y(0)}L${X(trace.start).toFixed(1)} ${Y(0)}Z`);
    trace.tip.setAttribute("cx", X(trace.end));
    trace.tip.setAttribute("cy", Y(trace.y[SEGMENTS]));
  }

  function measure() {
    if (!container.clientWidth || !target) return;
    width = drawing.clientWidth || container.clientWidth;
    drawing.setAttribute("viewBox", `0 0 ${width} ${height}`);
    pickDates();
    restart();
  }

  function pickDates() {
    const place = Math.max(2, Math.floor(width / 110));
    const step = stepsX.find((p) => (target.xMax - target.xMin) / p <= place) ?? stepsX.at(-1);
    target.dates = [];
    for (let x = Math.ceil(target.xMin / step) * step; x <= target.xMax; x += step) target.dates.push(x);
  }

  function renderLegend() {
    legend.hidden = all.length < 2;
    const content = all.map((s) => s.name + s.crypto).join();
    if (legend.dataset.content !== content) {
      legend.dataset.content = content;
      legend.replaceChildren(...all.map((s) => {
        const button = el("button", { type: "button", title: t`Show or hide this curve`, class: s.guide ? "guide" : null, "data-crypto": s.crypto }, s.name);
        button.addEventListener("click", () => {
          if (!switchedOff.delete(s.name)) switchedOff.add(s.name);
          show(all);
        });
        return button;
      }));
    }
    all.forEach((s, i) => legend.children[i].setAttribute("aria-pressed", !switchedOff.has(s.name)));
  }

  function show(series) {
    all = series.filter((s) => s.points.length > 1);
    // Switching off the last curve switches them all back on: an empty chart is of no use
    if (all.every((s) => switchedOff.has(s.name))) switchedOff.clear();
    series = all.filter((s) => !switchedOff.has(s.name));
    empty.hidden = series.length > 0;
    drawing.style.display = details.style.display = series.length ? "" : "none";
    renderLegend();
    if (!series.length) return;
    drawing.setAttribute("aria-label", title());

    const first = !target;
    const xs = [...new Set(series.flatMap((s) => s.points.map((p) => p[0])))].sort((a, b) => a - b);
    if (stacked) series = stack(series, xs);
    const marks = roundSteps(Math.max(...series.flatMap((s) => s.points.map((p) => p[1]))) || 1);
    target = { series, xs, xMin: xs[0], xMax: xs.at(-1), max: marks.at(-1), marks, dates: [], traces: new Map() };
    if (first) Object.assign(view, { xMin: target.xMin, xMax: target.xMax, max: target.max });
    for (const [y, mark] of view.marks) mark.element.lastChild.textContent = formatAxis(y); // the unit may have changed
    for (const s of series) {
      const [start, end] = [s.points[0][0], s.points.at(-1)[0]];
      const curve = smoothCurve(s.points);
      target.traces.set(s.name, {
        start: (start - target.xMin) / (target.xMax - target.xMin),
        end: (end - target.xMin) / (target.xMax - target.xMin),
        y: Float64Array.from({ length: SEGMENTS + 1 }, (_, i) => curve(start + ((end - start) * i) / SEGMENTS)),
      });
      if (!view.traces.has(s.name)) view.traces.set(s.name, createTrace(target.traces.get(s.name)));
      applyRock(view.traces.get(s.name), s);
    }
    // The highest ones at the back: none hides the others
    const byHeight = [...series].sort((a, b) => b.points.at(-1)[1] - a.points.at(-1)[1]);
    layers.areas.append(...byHeight.map((s) => view.traces.get(s.name).area));
    if (details.open) fillFigures(); else figures.replaceChildren();
    measure();
  }

  function fillFigures() {
    figures.replaceChildren(table([
      { title: t`Date`, value: (x) => formatX(x) },
      ...target.series.map((s) => ({
        title: s.name, number: true, maskable,
        value: (x) => { const v = valueAt(s.values ?? s.points, x); return v == null ? "" : formatY(v); },
      })),
      ...(stacked && target.series.length > 1 ? [{ title: t`Total`, number: true, maskable, value: (x) => formatY(valueAt(target.series[0].points, x)) }] : []),
    ], [...target.xs].reverse()));
  }
  details.addEventListener("toggle", () => { if (details.open && !figures.childElementCount) fillFigures(); });

  // --- Crosshair: mouse, finger and arrow keys ------
  function aim(index, withTooltip = false) {
    active = clamp(index, 0, target.xs.length - 1);
    const x = target.xs[active];
    const place = X(shareOf(x));
    layers.overlay.style.opacity = 1;
    crosshair.style.transform = `translateX(${place}px)`;
    const lines = [];
    for (const s of target.series) {
      const value = valueAt(s.values ?? s.points, x);
      const { point } = view.traces.get(s.name);
      point.style.opacity = value == null ? 0 : 1;
      if (value == null) continue;
      point.style.transform = `translate(${place}px, ${Y(valueAt(s.points, x))}px)`;
      lines.push({ value: formatY(value), name: s.name, crypto: s.guide ? null : s.crypto });
    }
    if (stacked && lines.length > 1) lines.unshift({ value: formatY(valueAt(target.series[0].points, x)), name: t`in total` });
    if (!withTooltip) return;
    const box = drawing.getBoundingClientRect();
    showTooltip(box.left + place, box.top + height / 2, formatX(x), lines);
  }
  function leave() {
    active = null;
    hideTooltip();
    layers.overlay.style.opacity = 0;
  }
  drawing.addEventListener("pointermove", (e) => {
    const share = (e.clientX - drawing.getBoundingClientRect().left - MARGIN.left) / (width - MARGIN.left - MARGIN.right);
    const wanted = target.xMin + share * (target.xMax - target.xMin);
    let nearest = 0;
    target.xs.forEach((x, i) => { if (Math.abs(x - wanted) < Math.abs(target.xs[nearest] - wanted)) nearest = i; });
    if (nearest !== active) aim(nearest, true);
  });
  drawing.addEventListener("pointerleave", leave);
  drawing.addEventListener("blur", leave);
  drawing.addEventListener("keydown", (e) => {
    const step = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
    if (!step) return;
    e.preventDefault();
    aim((active ?? target.xs.length) + step, true);
  });

  new ResizeObserver(() => { if (container.clientWidth !== width) measure(); }).observe(container);
  return { show };
}

// --- Risk / yield map ------------------------------------------------------------------------

/**
 * One dot per validator: regular rewards on the left, the best yields at the top.
 * `show(points)`: [{key, x, y, size, color, name, mine, highlighted, lines}]
 */
export function createScatter(container, { title, formatX, formatY, labelX, labelY }) {
  const drawing = svg("svg", { height: 380, role: "img", "aria-label": title });
  const background = svg("g"), cloud = svg("g"), names = svg("g");
  drawing.append(background, cloud, names);
  container.replaceChildren(el("div", { class: "chart" }, drawing));
  const margin = { top: 20, right: 20, bottom: 46, left: 62 };
  let points = [], spots = [], dots = new Map(), hovered = null;

  function draw() {
    const width = drawing.clientWidth;
    if (!width || !points.length) return;
    drawing.setAttribute("viewBox", `0 0 ${width} 380`);
    // A few validators are very far from the others: we put them on the edge rather than squash the map
    const sorted = points.map((p) => p.x).sort((a, b) => a - b);
    const xMax = Math.max(.02, sorted[Math.floor(sorted.length * .95)]);
    const ys = points.map((p) => p.y).sort((a, b) => a - b);
    const step = .005;
    const yMin = Math.floor(ys[Math.floor(ys.length * .02)] / step) * step;
    const yMax = Math.ceil(ys.at(-1) / step) * step;
    const X = (x) => margin.left + (Math.min(x, xMax) / xMax) * (width - margin.left - margin.right);
    const Y = (y) => 380 - margin.bottom - ((Math.max(y, yMin) - yMin) / (yMax - yMin)) * (380 - margin.top - margin.bottom);

    background.replaceChildren();
    for (let y = yMin; y <= yMax + 1e-9; y += step) {
      background.append(svg("line", { class: "grid", x1: margin.left, x2: width - margin.right, y1: Y(y), y2: Y(y) }),
        svg("text", { x: margin.left - 10, y: Y(y) + 4, "text-anchor": "end" }, formatY(y)));
    }
    for (const x of roundSteps(xMax).filter((v) => v <= xMax)) {
      background.append(svg("text", { x: X(x), y: 380 - margin.bottom + 20, "text-anchor": "middle" }, formatX(x)));
    }
    background.append(
      svg("text", { class: "axis", x: width - margin.right, y: 374, "text-anchor": "end" }, labelX),
      svg("text", { class: "axis", x: margin.left + 8, y: margin.top - 6 }, labelY));

    const largest = Math.max(...points.map((p) => p.size));
    const remaining = new Map(dots);
    spots = [];
    dots = new Map();
    names.replaceChildren();
    // The big ones first, so that the small ones stay visible on top. Yours last.
    for (const p of [...points].sort((a, b) => (a.mine ?? false) - (b.mine ?? false) || b.size - a.size)) {
      const radius = 3.5 + 15 * Math.sqrt(p.size / largest);
      const dot = remaining.get(p.key) ?? svg("circle", { cx: 0, cy: 0 });
      remaining.delete(p.key);
      const [x, y] = [X(p.x), Y(p.y)];
      dot.setAttribute("class", `validator${p.highlighted || p.mine ? "" : " pale"}${p.mine ? " mine" : ""}`);
      dot.setAttribute("r", radius);
      dot.style.setProperty("--color", p.color);
      dot.style.transform = `translate(${x}px, ${y}px)`;
      dots.set(p.key, dot);
      spots.push({ ...p, px: x, py: y, radius });
      if (p.mine) names.append(svg("text", { class: "name", x: x > width * .7 ? x - radius - 8 : x + radius + 8, y: y + 5, "text-anchor": x > width * .7 ? "end" : "start" }, p.name));
    }
    for (const dot of remaining.values()) dot.remove();
    cloud.replaceChildren(...dots.values());
  }

  drawing.addEventListener("pointermove", (e) => {
    const box = drawing.getBoundingClientRect();
    const [x, y] = [e.clientX - box.left, e.clientY - box.top];
    let nearest = null, distance = 26;
    for (const p of spots) {
      const d = Math.max(0, Math.hypot(p.px - x, p.py - y) - p.radius);
      if (d < distance || (d === distance && p.radius < nearest.radius)) [nearest, distance] = [p, d];
    }
    if (nearest?.key === hovered) return;
    dots.get(hovered)?.classList.remove("hovered");
    hovered = nearest?.key ?? null;
    dots.get(hovered)?.classList.add("hovered");
    if (nearest) showTooltip(box.left + nearest.px + nearest.radius, box.top + nearest.py, nearest.name, nearest.lines);
    else hideTooltip();
  });
  drawing.addEventListener("pointerleave", () => {
    hideTooltip();
    dots.get(hovered)?.classList.remove("hovered");
    hovered = null;
  });
  let shownWidth = 0;
  new ResizeObserver(() => {
    if (container.clientWidth === shownWidth) return;
    shownWidth = container.clientWidth;
    draw();
  }).observe(container);
  return { show(incoming) { points = incoming; draw(); } };
}
