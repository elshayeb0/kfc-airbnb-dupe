import gsap from 'gsap';

interface Point {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

const pivot: Point = { x: 300, y: 180, z: 0 };
export const memoryPoints: readonly Point[] = [
  { x: 471, y: 120, z: 0 },
  { x: 115, y: 137, z: 0 },
  { x: 163, y: 270, z: 0 },
  { x: 448, y: 276, z: 0 },
  { x: 235, y: 78, z: 0 },
];

export const filamentPoints: readonly Point[] = [
  { x: 115, y: 137, z: -22 },
  { x: 205, y: 112, z: 14 },
  { x: 471, y: 120, z: 28 },
  { x: 163, y: 270, z: -12 },
  { x: 448, y: 276, z: 32 },
  { x: 235, y: 78, z: -35 },
  { x: 363, y: 314, z: 12 },
];

const controls: readonly { start: number; end: number; control: Point }[] = [
  { start: 0, end: 2, control: { x: 205, y: 90, z: -12 } },
  { start: 3, end: 4, control: { x: 230, y: 224, z: 10 } },
  { start: 5, end: 6, control: { x: 270, y: 115, z: -12 } },
];

const clamp = (n: number): number => Math.max(0, Math.min(1, n));
const smooth = (n: number): number => { const t = clamp(n); return t * t * (3 - 2 * t); };
const phase = (n: number, start: number, end: number): number => smooth((n - start) / (end - start));
const mix = (a: Point, b: Point, c: Point, t: number): Point => ({
  x: (1-t)**2*a.x + 2*(1-t)*t*b.x + t*t*c.x,
  y: (1-t)**2*a.y + 2*(1-t)*t*b.y + t*t*c.y,
  z: (1-t)**2*a.z + 2*(1-t)*t*b.z + t*t*c.z,
});

export function filamentPath(index: number, project: (point: Point) => Point): string {
  const curve = controls[index]!;
  const a = filamentPoints[curve.start]!;
  const b = filamentPoints[curve.end]!;
  const reflected = { x: 2*pivot.x-curve.control.x, y: 2*pivot.y-curve.control.y, z: -curve.control.z };
  const points = Array.from({ length: 41 }, (_, i) => project(i <= 20
    ? mix(a, curve.control, pivot, i/20) : mix(pivot, reflected, b, (i-20)/20)));
  return points.map((p, i) => `${i ? 'L' : 'M'}${p.x.toFixed(2)} ${p.y.toFixed(2)}`).join(' ');
}

export function memoryPath(point: Point, center: Point, index: number): string {
  const dx = point.x - center.x;
  const dy = point.y - center.y;
  const bend = index % 2 === 0 ? 34 : -34;
  return `M${center.x} ${center.y} Q${(center.x+point.x)/2-dy*.18+bend*.15} ${(center.y+point.y)/2+dx*.26+(index%2 ? 12 : -8)} ${point.x} ${point.y}`;
}

/** Owns the chapter's optical geometry and scroll playheads.
 * React owns story selection and navigation; decorative updates never rerender React.
 */
export function installStoryMotion(root: HTMLElement, space: HTMLElement): () => void {
  const heading = root.querySelector<HTMLElement>('.story-heading');
  if (!heading) return () => {};
  const media = matchMedia('(min-width:901px) and (prefers-reduced-motion:no-preference) and (forced-colors:none)');
  const fine = matchMedia('(hover:hover) and (pointer:fine)');
  const controller = new AbortController();
  const signal = controller.signal;
  const paths = Array.from(space.querySelectorAll<SVGPathElement>('[data-story-filament]'));
  const points = Array.from(space.querySelectorAll<SVGCircleElement>('[data-story-point]'));
  const cores = Array.from(space.querySelectorAll<SVGElement>('[data-story-core]'));
  const threads = Array.from(space.querySelectorAll<SVGPathElement>('.story-memory-thread'));
  const nodes = Array.from(space.querySelectorAll<HTMLButtonElement>('.story-node'));
  const pulse = space.querySelector<SVGCircleElement>('.story-memory-pulse');
  const variables = ['head','copy','life','motion-x','motion-y','reveal-head','reveal-assembly','reveal-memories','reveal-editorial','reveal-warmth'];
  let elapsed = 0;
  let x = 0, y = 0, vx = 0, vy = 0, tx = 0, ty = 0;
  let pointer: { x: number; y: number } | null = null;
  let visible = false, running = false;
  let selected = threads.findIndex(thread => thread.hasAttribute('data-active'));
  let impulse = 1;

  function property(name: string, value: number, unit = ''): void {
    root.style.setProperty(`--story-${name}`, value.toFixed(4) + unit);
  }

  function reveal(): void {
    if (!media.matches) {
      variables.forEach(key => root.style.removeProperty(`--story-${key}`));
      return;
    }
    const h = window.innerHeight;
    const bounds = space.getBoundingClientRect();
    const title = heading!.getBoundingClientRect();
    const entranceDistance = Math.min(h*.56, Math.max(h*.30, bounds.height*.88));
    const exitDistance = Math.min(h*.48, Math.max(h*.23, bounds.height*.75));
    const progress = Math.min(clamp((h*1.04-bounds.top)/entranceDistance), clamp((bounds.bottom-h*.04)/exitDistance));
    const head = smooth(Math.min(clamp((h*.99-title.top)/(h*.42)), clamp((title.bottom+h*.08)/(h*.38))));
    const assembly = phase(progress,0,.53);
    const memories = phase(progress,.25,.79);
    const editorial = phase(progress,.42,.92);
    property('head',head);
    property('copy',phase(progress,.08,.74));
    property('life',phase(progress,0,.82));
    property('reveal-head',head);
    property('reveal-assembly',assembly);
    property('reveal-memories',memories);
    property('reveal-editorial',editorial);
    property('reveal-warmth',assembly*(1-memories*.7));
  }

  function paint(staticPose: boolean): void {
    const ax = staticPose ? 0 : Math.sin(elapsed*.36)*.16 + y*.012;
    const ay = staticPose ? 0 : Math.sin(elapsed*.29)*.27 + x*.013;
    const az = staticPose ? 0 : Math.sin(elapsed*.23)*.09 + x*.0035;
    const driftX = staticPose ? 0 : x;
    const driftY = staticPose ? 0 : y + Math.sin(elapsed*.65)*9;
    const project = (p: Point): Point => {
      const a = p.x-pivot.x, b = p.y-pivot.y;
      const yy = b*Math.cos(ax)-p.z*Math.sin(ax);
      const zz = b*Math.sin(ax)+p.z*Math.cos(ax);
      const xx = a*Math.cos(ay)+zz*Math.sin(ay);
      const depth = -a*Math.sin(ay)+zz*Math.cos(ay);
      const rx = xx*Math.cos(az)-yy*Math.sin(az);
      const ry = xx*Math.sin(az)+yy*Math.cos(az);
      const perspective = 720/(720-depth);
      return { x: pivot.x+rx*perspective+driftX, y: pivot.y+ry*perspective+driftY, z: depth };
    };
    property('motion-x',driftX,'px');
    property('motion-y',driftY,'px');
    const center = project(pivot);
    paths.forEach((path, i) => path.setAttribute('d', filamentPath(i, project)));
    points.forEach(point => {
      const p = project(filamentPoints[Number(point.dataset.storyPoint)]!);
      point.setAttribute('cx', p.x.toFixed(2));
      point.setAttribute('cy', p.y.toFixed(2));
    });
    cores.forEach(core => {
      core.setAttribute('cx',center.x.toFixed(2));
      core.setAttribute('cy',center.y.toFixed(2));
    });
    const next = threads.findIndex(thread => thread.hasAttribute('data-active'));
    if (next !== selected) { selected = next; impulse = 0; }
    threads.forEach((thread, index) => thread.setAttribute('d',memoryPath(memoryPoints[index]!,center,index)));
    nodes.forEach((node, index) => {
      const p = memoryPoints[index]!;
      const distance = pointer ? Math.hypot(pointer.x-p.x,pointer.y-p.y) : Infinity;
      node.style.setProperty('--story-memory-near',String(clamp(1-distance/110)));
    });
    if (pulse) {
      const thread = threads[selected];
      if (thread && impulse < 1 && !staticPose) {
        const p = thread.getPointAtLength(thread.getTotalLength()*smooth(impulse));
        pulse.setAttribute('cx',String(p.x));
        pulse.setAttribute('cy',String(p.y));
        pulse.setAttribute('opacity',String(Math.sin(Math.PI*impulse)*.85));
      } else pulse.setAttribute('opacity','0');
    }
  }

  function tick(_time: number, deltaMs: number): void {
    const dt = Math.min(deltaMs/1000,.032);
    // Substeps make the damped response stable across refresh rates.
    for (let i=0;i<2;i+=1) {
      vx += ((tx-x)*120-vx*20)*dt/2;
      vy += ((ty-y)*120-vy*20)*dt/2;
      x += vx*dt/2;
      y += vy*dt/2;
    }
    elapsed += dt;
    impulse = Math.min(1,impulse+dt/1.15);
    paint(false);
  }

  function stop(): void {
    if (running) gsap.ticker.remove(tick);
    running = false;
  }

  function synchronize(): void {
    reveal();
    const shouldRun = media.matches && visible && !document.hidden && root.dataset.storyPaused !== 'true';
    if (shouldRun && !running) {
      running = true;
      gsap.ticker.add(tick);
    } else if (!shouldRun) {
      stop();
      if (!media.matches) {
        x = y = vx = vy = tx = ty = 0;
        pointer = null;
        paint(true);
      }
    }
  }

  const enter = (event: PointerEvent): void => {
    if (!fine.matches || !media.matches || event.pointerType === 'touch' || root.dataset.storyPaused === 'true') return;
    const bounds = space.getBoundingClientRect();
    pointer = { x: (event.clientX-bounds.left)/Math.max(1,bounds.width)*600, y: (event.clientY-bounds.top)/Math.max(1,bounds.height)*400 };
    tx = (clamp(pointer.x/600)-.5)*46;
    ty = (clamp(pointer.y/400)-.5)*32;
  };
  const leave = (): void => { tx = ty = 0; pointer = null; };
  let scrollFrame: number | null = null;
  const schedule = (): void => {
    if (scrollFrame === null) scrollFrame = requestAnimationFrame(() => {
      scrollFrame = null;
      synchronize();
    });
  };
  const intersection = new IntersectionObserver(entries => {
    visible = entries.some(entry => entry.isIntersecting);
    synchronize();
  });
  const resize = new ResizeObserver(schedule);
  intersection.observe(root);
  resize.observe(root);
  resize.observe(space);
  window.addEventListener('scroll',schedule,{ passive:true,signal });
  window.addEventListener('resize',schedule,{signal});
  document.addEventListener('visibilitychange',synchronize,{signal});
  media.addEventListener('change',synchronize,{signal});
  space.addEventListener('pointermove',enter,{passive:true,signal});
  space.addEventListener('pointerleave',leave,{signal});
  root.addEventListener('aero:story-motion',synchronize,{signal});
  // Never delay the fully visible static fallback.
  paint(true);
  synchronize();
  return () => {
    stop();
    controller.abort();
    intersection.disconnect();
    resize.disconnect();
    if (scrollFrame !== null) cancelAnimationFrame(scrollFrame);
    variables.forEach(key => root.style.removeProperty(`--story-${key}`));
  };
}
