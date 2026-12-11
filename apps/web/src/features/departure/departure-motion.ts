import { departureModes, type DepartureMode } from './departure-materials';

const clamp = (value: number): number => Math.max(0, Math.min(1, value));
const range = (value: number, min: number, max: number): number => Math.max(min, Math.min(max, value));
const mod = (value: number, count: number): number => ((value % count) + count) % count;
const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;

interface Geometry {
  x: number; y: number; z: number;
  rx: number; ry: number; rz: number;
  w: number; h: number; radius: number; scale: number;
}

/** The accepted V3 orbital geometry, including its narrow-screen projection. */
export function departureGeometry(kind: DepartureMode, distance: number, width: number, height: number): Geometry {
  const a = Math.abs(distance);
  const focus = clamp(1 - a);
  const spread = Math.sign(distance) * (1 - Math.exp(-a * .8));
  const mobile = width < 700;
  const result: Geometry = {
    x: spread * width * .52, y: a * 9, z: -a * 65,
    rx: 0, ry: -distance * 16, rz: 0,
    w: width * .27, h: height * .79, radius: 9,
    scale: 1 - Math.min(a, 3) * .105,
  };
  if (kind === 'countries') {
    result.x = spread * width * .53; result.y = a * 16;
    result.rz = distance * 11; result.ry = -distance * 12;
    result.w = width * (mobile ? .44 : .27);
  } else if (kind === 'cities') {
    result.x = spread * width * .61; result.y = a * 6;
    result.w = width * lerp(.34, .46, focus) * (mobile ? 1.3 : 1);
    result.h = height * lerp(.44, .63, focus);
    result.ry = -distance * 22; result.radius = 6;
    result.scale = 1 - Math.min(a, 3) * .13;
  } else if (kind === 'airports') {
    result.x = spread * width * .63; result.y = a * 4;
    result.w = width * lerp(.30, .55, focus) * (mobile ? 1.25 : 1);
    result.h = height * lerp(.36, .72, focus);
    result.radius = 50; result.ry = -distance * 28; result.rz = distance * 3;
    result.scale = 1 - Math.min(a, 3) * .095;
  } else {
    result.w = result.h = Math.min(width * (mobile ? .44 : .27), height * .79);
    result.y = a * 10; result.radius = 50;
    result.ry = -distance * 29; result.rz = distance * 7;
    result.scale = 1 - Math.min(a, 3) * .095;
  }
  return result;
}

/** Exact integration of the approved critically damped spring. */
export function departureSpring(position: number, target: number, velocity: number, dt: number): { position: number; velocity: number } {
  const omega = 13;
  const error = position - target;
  const temp = (velocity + omega * error) * dt;
  const decay = Math.exp(-omega * dt);
  const next = target + (error + temp) * decay;
  const speed = (velocity - omega * temp) * decay;
  return Math.abs(next - target) < .001 && Math.abs(speed) < .015
    ? { position: target, velocity: 0 }
    : { position: next, velocity: speed };
}

export interface DepartureMotionData {
  mode: DepartureMode;
  requestKey: string;
  pending: boolean;
  count: number;
}

interface Gesture {
  id: number; x: number; y: number; startPosition: number;
  lastX: number; lastTime: number; speed: number; moved: boolean;
}

interface Shell {
  el: HTMLButtonElement;
  hover: number;
}

interface MotionSelection { index: number; expanded: boolean }

export interface DepartureMotion {
  update: (data: DepartureMotionData) => void;
  move: (delta: number) => void;
  dispose: () => void;
}

/**
 * Owns only physical presentation and gestures. React owns record content,
 * fetching, category semantics, and the directory/account panels.
 * One demand-driven frame loop; no DOM data parsing or mutation observers.
 */
export function createDepartureMotion(section: HTMLElement, stage: HTMLElement, header: HTMLElement,
  onSelection: (selection: MotionSelection) => void, onSettled: (index: number) => void): DepartureMotion {
  const controller = new AbortController();
  const { signal } = controller;
  const reduced = matchMedia('(prefers-reduced-motion:reduce)');
  const forced = matchMedia('(forced-colors:active)');
  const animated = (): boolean => !reduced.matches && !forced.matches;

  let data: DepartureMotionData = { mode: 'airports', requestKey: '', pending: true, count: 0 };
  let shells: Shell[] = [];
  let position = 0, target = 0, velocity = 0;
  let expansion = 0, expanded = false;
  let gesture: Gesture | null = null;
  let dragging = false, suppressClick = false, focusAfter = false;
  let pressed: HTMLButtonElement | null = null, hovered: HTMLButtonElement | null = null;
  let frame: number | null = null, lastTime: number | null = null;
  let width = stage.clientWidth, height = stage.clientHeight;
  let headerDirty = true;
  let weights = [0, 0, 1, 0], fromWeights = [...weights], targetWeights = [...weights];
  let morphStart = 0;
  let sheenX = 28, sheenY = 18, targetSheenX = 28, targetSheenY = 18;
  let published: MotionSelection = { index: -1, expanded: false };
  let lastAnnouncedIndex = -1;
  let coinFlip: { started: number; previousOpen: boolean } | null = null;
  const nearest = (): number => shells.length ? mod(Math.round(position), shells.length) : 0;
  const distance = (index: number): number => mod(index - position + shells.length / 2, shells.length) - shells.length / 2;

  function schedule(): void {
    if (frame === null && !signal.aborted) frame = requestAnimationFrame(paint);
  }

  function blend(d: number): Geometry {
    const result: Geometry = { x: 0, y: 0, z: 0, rx: 0, ry: 0, rz: 0, w: 0, h: 0, radius: 0, scale: 0 };
    departureModes.forEach((kind, index) => {
      const weight = weights[index] ?? 0;
      if (weight < .0001) return;
      const g = departureGeometry(kind, d, width, height);
      for (const key of Object.keys(result) as (keyof Geometry)[]) result[key] += g[key] * weight;
    });
    return result;
  }

  function publish(): void {
    const index = data.count && !data.pending ? nearest() : 0;
    if (published.index !== index || published.expanded !== expanded) {
      published = { index, expanded };
      onSelection(published);
    }
  }

  function paint(now: number): void {
    frame = null;
    const dt = lastTime === null ? 1 / 60 : range((now - lastTime) / 1000, 0, .05);
    lastTime = now;
    if (!animated()) {
      position = target; velocity = 0; expansion = Number(expanded); weights = [...targetWeights];
    } else {
      if (!dragging) {
        const next = departureSpring(position, target, velocity, dt);
        position = next.position; velocity = next.velocity;
      }
      const p = clamp((now - morphStart) / 1050);
      weights = fromWeights.map((value, index) => lerp(value, targetWeights[index] ?? 0, p * p * (3 - 2 * p)));
      expansion = lerp(expansion, Number(expanded), 1 - Math.exp(-12 * dt));
      if (Math.abs(expansion - Number(expanded)) < .002) expansion = Number(expanded);
    }

    const damping = animated() ? 1 - Math.exp(-16 * dt) : 1;
    sheenX = lerp(sheenX, targetSheenX, damping);
    sheenY = lerp(sheenY, targetSheenY, damping);
    section.style.setProperty('--departure-sheen-x', `${sheenX}%`);
    section.style.setProperty('--departure-sheen-y', `${sheenY}%`);
    ['folio', 'city', 'airport', 'currency'].forEach((key, index) => {
      section.style.setProperty(`--departure-weight-${key}`, (weights[index] ?? 0).toFixed(4));
    });

    if (headerDirty) {
      headerDirty = false;
      // Original word assembly, with the native header as the only scroll target.
      const bounds = header.getBoundingClientRect();
      const h = window.innerHeight;
      const progress = animated() && innerWidth > 700 ? clamp(Math.min(
        (h * 1.03 - bounds.top) / (h * .43), (bounds.bottom + h * .1) / (h * .36))) : 1;
      section.style.setProperty('--departure-head', (progress * progress * (3 - 2 * progress)).toFixed(4));
    }

    const city = weights[1] ?? 0, airport = weights[2] ?? 0, coin = weights[3] ?? 0;
    stage.toggleAttribute('data-departure-air', airport > .025 || data.mode === 'airports');
    stage.toggleAttribute('data-departure-open', expanded);
    const selected = nearest();
    // Turn in the local orbit transform, not the independent CSS rotate property.
    // Exactly one face is visible; the switch occurs when the coin is edge-on.
    const turnProgress = coinFlip ? clamp((now - coinFlip.started) / 620) : 1;
    if (turnProgress >= 1 || !animated()) coinFlip = null;
    const turn = coinFlip ? 84 * Math.sin(Math.PI * turnProgress) : 0;
    const faceOpen = coinFlip && turnProgress < .5 ? coinFlip.previousOpen : expanded;
    let hoverMoving = false;
    for (let i = 0; i < shells.length; i++) {
      const shell = shells[i];
      if (!shell) continue;
      const el = shell.el;
      const d = distance(i), a = Math.abs(d), focus = clamp(1 - a);
      const active = selected === i;
      const g = blend(d);
      const hoverTarget = !dragging && hovered === el ? 1 : 0;
      shell.hover = lerp(shell.hover, hoverTarget, damping);
      hoverMoving ||= Math.abs(shell.hover - hoverTarget) > .002;
      const expand = expansion * focus;
      g.w = lerp(g.w, Math.min(width * .77, 680), expand);
      g.h = lerp(g.h, height * .85, expand);
      g.radius = lerp(g.radius, 8, expand);
      const scale = (g.scale + shell.hover * .036) * (pressed === el ? .965 : 1);
      const lift = shell.hover * 9;

      // V5 material-specific corrections, consolidated into this same paint.
      const diameter = Math.min(width * (width < 700 ? .44 : .27), height * .79);
      const inferredExpansion = clamp((g.w - diameter) / Math.max(1, Math.min(width * .77, 680) - diameter));
      const coinSize = diameter * (1 + inferredExpansion * .06);
      const coinCorrection = coin * focus;
      const w = lerp(g.w * (1 - airport * .09), coinSize, coinCorrection);
      const objectHeight = lerp(g.h * (1 - airport * .10), coinSize, coinCorrection);
      const radius = lerp(g.radius, 50, coinCorrection);
      const baseAlpha = clamp((2.65 - a) / .55) * (1 - Math.min(a, 3) * .19) * (1 - expansion * (1 - focus) * .65);
      const span = width * lerp(.61, .63, airport);
      const normalized = range(Math.abs(g.x) / Math.max(span, 1), 0, .995);
      const visualDistance = -Math.log(1 - normalized) / .8;
      const principalAlpha = clamp((1.95 - visualDistance) / .62);
      const cinematic = clamp(city + airport);
      let alpha = lerp(baseAlpha, principalAlpha, cinematic);
      if (!active) alpha *= lerp(1, data.mode === 'cities' ? .07 : data.mode === 'airports' ? .18 : .55, expansion);
      if (!data.count && !data.pending) alpha = 0;
      const interactive = !data.pending && i < data.count && alpha > .25;

      el.style.setProperty('--departure-width', `${w.toFixed(2)}px`);
      el.style.setProperty('--departure-height', `${objectHeight.toFixed(2)}px`);
      el.style.setProperty('--departure-radius', `calc(${radius * (1 - city)}% + ${lerp(13, 22, focus) * city}px)`);
      el.style.setProperty('--departure-alpha', alpha.toFixed(4));
      el.style.setProperty('--departure-native-copy', !data.pending && (data.mode === 'countries' || data.mode === 'currencies')
        ? clamp((1 - cinematic - .20) * 1.25).toFixed(3) : '0');
      el.style.setProperty('--departure-drift', `${animated() ? range(-g.x * .05 + (sheenX - 50) * .24, -22, 22) : 0}px`);
      el.style.setProperty('--departure-focus', focus.toFixed(3));
      el.style.setProperty('--departure-hover', shell.hover.toFixed(3));
      el.style.setProperty('--departure-coin-face', active && faceOpen ? '1' : '0');
      el.style.setProperty('--departure-coin-copy', active && coinFlip ? Math.abs(Math.cos(turn * Math.PI / 180)).toFixed(3) : '1');
      el.style.transform = `translate(-50%,-50%) translate3d(${g.x}px,${g.y - lift}px,${g.z + lift}px) rotateX(${g.rx}deg) rotateY(${g.ry + (active && data.mode === 'currencies' ? turn : 0)}deg) rotateZ(${g.rz}deg) scale(${scale})`;
      el.style.zIndex = String(Math.round(100 - a * 15));
      el.style.pointerEvents = interactive ? 'auto' : 'none';
      el.inert = !interactive;
      el.toggleAttribute('data-departure-retired', alpha < .15);
      el.dataset.departureSide = g.x > 5 ? 'right' : 'left';
      el.toggleAttribute('data-selected', active);
      el.tabIndex = active && interactive ? 0 : -1;
      el.setAttribute('aria-pressed', String(active));
      if (active && interactive) el.setAttribute('aria-expanded', String(expanded));
      else el.removeAttribute('aria-expanded');
    }

    publish();
    const settling = Math.abs(position - target) > .001 || Math.abs(velocity) > .015;
    if (!data.pending && data.count && !dragging && !settling && lastAnnouncedIndex !== selected) {
      lastAnnouncedIndex = selected;
      onSettled(selected);
    }
    if (focusAfter && !dragging && !settling && !data.pending) {
      shells[selected]?.el.focus({ preventScroll: true });
      focusAfter = false;
    }
    const morphing = weights.some((value, index) => Math.abs(value - (targetWeights[index] ?? 0)) > .0001);
    if (animated() && (coinFlip !== null || morphing || (!dragging && settling) || hoverMoving ||
      Math.abs(expansion - Number(expanded)) > .002 ||
      Math.abs(sheenX - targetSheenX) + Math.abs(sheenY - targetSheenY) > .05)) schedule();
    else lastTime = null;
  }

  function cancelGesture(): void {
    const current = gesture;
    gesture = null; dragging = false; pressed = null; hovered = null;
    delete stage.dataset.dragging;
    if (current && stage.hasPointerCapture(current.id)) stage.releasePointerCapture(current.id);
  }

  function update(next: DepartureMotionData): void {
    const modeChanged = next.mode !== data.mode;
    const requestChanged = next.requestKey !== data.requestKey;
    const becameReady = data.pending && !next.pending;
    if (requestChanged || modeChanged) {
      cancelGesture(); expanded = false; focusAfter = false; coinFlip = null; lastAnnouncedIndex = -1;
      // Preserve the current fractional pose while rebasing the selected shell.
      position -= Math.round(position);
      target = 0; velocity = 0;
    }
    if (modeChanged) {
      fromWeights = [...weights];
      targetWeights = departureModes.map(mode => Number(mode === next.mode));
      morphStart = performance.now();
    }
    if (becameReady) { position = target = 0; velocity = 0; }
    data = next;
    width = stage.clientWidth; height = stage.clientHeight; headerDirty = true;
    const previous = new Map(shells.map(shell => [shell.el, shell]));
    shells = Array.from(stage.querySelectorAll<HTMLButtonElement>('[data-departure-shell]'))
      .map(el => previous.get(el) ?? { el, hover: 0 });
    if (!shells.length) position = target = velocity = 0;
    paint(performance.now());
  }

  function choose(value: number, keyboard: boolean): void {
    if (data.pending || !data.count) return;
    coinFlip = null; expanded = false; target = Math.round(value); focusAfter = keyboard;
    if (keyboard) stage.focus({ preventScroll: true });
    if (!animated()) { position = target; velocity = 0; }
    schedule();
  }

  function objectFrom(event: Event): HTMLButtonElement | null {
    return event.target instanceof Element ? event.target.closest<HTMLButtonElement>('[data-departure-shell]') : null;
  }

  stage.addEventListener('click', event => {
    if (suppressClick && event.detail !== 0) {
      event.preventDefault(); event.stopPropagation(); suppressClick = false; return;
    }
    if (data.pending || !data.count) return;
    const el = objectFrom(event);
    const index = shells.findIndex(shell => shell.el === el);
    if (index < 0 || !el || el.inert) return;
    if (index === nearest() && Math.abs(position - target) < .015) {
      if (coinFlip) return;
      if (data.mode === 'currencies' && animated()) {
        coinFlip = { started: performance.now(), previousOpen: expanded };
      }
      expanded = !expanded;
      schedule();
    } else choose(position + distance(index), event.detail === 0);
  }, { signal });

  stage.addEventListener('keydown', event => {
    delete stage.dataset.departurePointer;
    if (data.pending || !data.count) return;
    switch (event.key) {
      case 'ArrowLeft': event.preventDefault(); choose(target - 1, true); break;
      case 'ArrowRight': event.preventDefault(); choose(target + 1, true); break;
      case 'Home': event.preventDefault(); choose(target - mod(target, data.count), true); break;
      case 'End': event.preventDefault(); choose(target - mod(target, data.count) + data.count - 1, true); break;
      case 'Escape': coinFlip = null; expanded = false; schedule(); break;
    }
  }, { signal });
  document.addEventListener('keydown', () => { delete stage.dataset.departurePointer; }, { signal, capture: true });

  stage.addEventListener('pointerdown', event => {
    if (!event.isPrimary || event.button !== 0 || data.pending || !data.count) return;
    stage.dataset.departurePointer = '';
    suppressClick = false; focusAfter = false; pressed = objectFrom(event);
    gesture = { id: event.pointerId, x: event.clientX, y: event.clientY, startPosition: position,
      lastX: event.clientX, lastTime: performance.now(), speed: 0, moved: false };
    schedule();
  }, { signal });

  stage.addEventListener('pointermove', event => {
    if (event.pointerType !== 'touch') {
      const bounds = stage.getBoundingClientRect();
      targetSheenX = clamp((event.clientX - bounds.left) / Math.max(bounds.width, 1)) * 100;
      targetSheenY = clamp((event.clientY - bounds.top) / Math.max(bounds.height, 1)) * 100;
      hovered = objectFrom(event); schedule();
    }
    if (!gesture || gesture.id !== event.pointerId) return;
    const dx = event.clientX - gesture.x, dy = event.clientY - gesture.y;
    if (!gesture.moved) {
      if (Math.abs(dy) > 10 && Math.abs(dy) > Math.abs(dx)) {
        gesture = null; pressed = null; schedule(); return;
      }
      if (Math.abs(dx) < 7 || data.count < 2) return;
      gesture.moved = true; dragging = true; coinFlip = null; expanded = false;
      gesture.startPosition = position; gesture.x = gesture.lastX = event.clientX;
      gesture.lastTime = performance.now(); velocity = 0;
      stage.dataset.dragging = ''; stage.setPointerCapture(event.pointerId);
    }
    const spacing = Math.max(90, Math.min(240, width * .2));
    const now = performance.now();
    const speed = -(event.clientX - gesture.lastX) / spacing / Math.max(.008, (now - gesture.lastTime) / 1000);
    gesture.speed = gesture.speed * .38 + speed * .62;
    gesture.lastX = event.clientX; gesture.lastTime = now;
    position = gesture.startPosition - (event.clientX - gesture.x) / spacing;
    if (!animated()) position = Math.round(position);
    target = position; schedule();
  }, { signal });

  function finish(event: PointerEvent): void {
    pressed = null;
    if (!gesture || gesture.id !== event.pointerId) { schedule(); return; }
    const current = gesture; gesture = null; dragging = false;
    delete stage.dataset.dragging;
    if (stage.hasPointerCapture(event.pointerId)) stage.releasePointerCapture(event.pointerId);
    if (current.moved) {
      suppressClick = true;
      const speed = event.type === 'pointerup' && performance.now() - current.lastTime < 110
        ? range(current.speed, -8, 8) : 0;
      const momentum = animated() ? range(speed * .15, -1.65, 1.65) : 0;
      velocity = animated() ? speed : 0;
      target = Math.round(position + momentum);
      if (!animated()) position = target;
    }
    schedule();
  }

  stage.addEventListener('pointerup', finish, { signal });
  stage.addEventListener('pointercancel', finish, { signal });
  stage.addEventListener('lostpointercapture', finish, { signal });
  stage.addEventListener('pointerleave', () => {
    hovered = null; targetSheenX = 28; targetSheenY = 18;
    if (gesture && !gesture.moved) { gesture = null; pressed = null; }
    schedule();
  }, { signal });
  window.addEventListener('pointerup', event => { if (gesture && !dragging) finish(event); }, { signal });
  window.addEventListener('blur', () => {
    cancelGesture(); target = Math.round(position); velocity = 0; schedule();
  }, { signal });
  window.addEventListener('scroll', () => { headerDirty = true; schedule(); }, { signal, passive: true });
  window.addEventListener('resize', () => { width = stage.clientWidth; height = stage.clientHeight; headerDirty = true; schedule(); }, { signal });
  const resize = new ResizeObserver(() => { width = stage.clientWidth; height = stage.clientHeight; headerDirty = true; schedule(); });
  resize.observe(stage);
  resize.observe(header);
  reduced.addEventListener('change', () => { coinFlip = null; headerDirty = true; schedule(); }, { signal });
  forced.addEventListener('change', () => { coinFlip = null; headerDirty = true; schedule(); }, { signal });

  return {
    update(next): void {
      if (frame !== null) { cancelAnimationFrame(frame); frame = null; }
      update(next);
    },
    move(delta): void { choose(target + delta, false); },
    dispose(): void {
      cancelGesture(); controller.abort(); resize.disconnect(); coinFlip = null;
      if (frame !== null) cancelAnimationFrame(frame);
    },
  };
}
