// AERO CURSOR — RC-04.1
// Preserves approved RC-02.1 and RC-04.1 sources.
// Browser-only initialization with lifecycle cleanup.

export function installAeroCursor() {


(() => {
  'use strict';

  // AERO CURSOR — RC-02
  // Adaptive Glass / Unified Motion

  window.__aeroCursorRC01?.destroy();
  window.__aeroCursorTest?.destroy();

  const controller = new AbortController();
  const { signal } = controller;
  const root = document.documentElement;

  // =========================================
  // 01 / DESIGN CONFIGURATION
  // =========================================

  const config = {
    duration: 230,
    pressScale: 0.9,
    material: 1
  };

  const modes = {
    ambient:   [42, 38, 'dot'],
    action:    [50, 40, 'hand'],
    explore:   [50, 40, 'hand'],
    drag:      [60, 44, 'grab'],
    dragging:  [52, 38, 'grabbing'],
    text:      [18, 32, 'text'],
    precision: [50, 40, 'hand'],
    calendar:  [50, 40, 'hand'],
    select:    [50, 40, 'hand'],
    next:      [50, 40, 'hand'],
    previous:  [50, 40, 'hand'],
    chapter:   [50, 40, 'hand'],
    disabled:  [34, 34, 'blocked']
  };

  const optics = {
    saturation: 1.30,
    contrast: 1.16,
    brightness: 1.10,
    blur: 0.15,
    optics: true
  };

  const physics = {
    elongation: 0.38,
    compression: 0.24,
    displacement: 4,
    frequency: 19,
    damping: 0.82,
    fullSpeed: 1.8,
    sensitivity: 0.65,
    hold: 32,
    decay: 65,
    enabled: true
  };

  const pointerPhysics = {
    enabled: true,
    elongation: 0.14,
    compression: 0.09,
    fullSpeed: 1.4,
    sensitivity: 0.7,
    hold: 25,
    decay: 55
  };

  const aliases = {
    navigation: 'action',
    hover: 'action',
    primary: 'action',
    orbit: 'drag',
    grab: 'drag',
    waypoint: 'precision',
    timeline: 'drag'
  };

  const bindings = [];

  const media = matchMedia(
    '(pointer: fine) and (hover: hover) and ' +
    '(prefers-reduced-motion: no-preference) and ' +
    '(forced-colors: none)'
  );

  const POPUP = `
    select,
    input[type="date"],
    input[type="datetime-local"],
    input[type="month"],
    input[type="week"],
    input[type="time"],
    input[type="color"],
    input[type="file"]
  `;

  const ACTION = `
    a[href], button, summary,
    [role="button"], [role="link"],
    [role="tab"], [role="checkbox"],
    [role="radio"], [role="switch"]
  `;

  const UNSUPPORTED = CSS.supports(
    'selector(:popover-open)'
  )
    ? 'iframe, dialog[open], :popover-open'
    : 'iframe, dialog[open]';

  // =========================================
  // 02 / OPTICAL MATERIAL
  // =========================================

  const style = document.createElement('style');

  style.id = 'aero-rc02-style';

  style.textContent = `
    html.aero-rc01-active,
    html.aero-rc01-active *,
    html.aero-rc01-active *::before,
    html.aero-rc01-active *::after {
      cursor: none !important;
    }

    #aero-rc01 {
      position: fixed;
      top: 0;
      left: 0;
      width: 0;
      height: 0;
      z-index: 2147483647;
      pointer-events: none !important;
      visibility: hidden;
      will-change: transform;
    }

    #aero-rc01[data-visible="true"] {
      visibility: visible;
    }

    #aero-rc01 * {
      pointer-events: none !important;
    }

    #aero-rc01-motion,
    #aero-rc02-pointer-motion {
      transform-origin: 0 0;
    }

    #aero-rc01-glass {
      position: absolute;
      top: -20px;
      left: -28px;

      width: 56px;
      height: 40px;
      border-radius: 50%;

      border: 0;
      outline: 0;

      background:
        radial-gradient(
          ellipse at 28% 4%,
          rgba(255,255,255,.30),
          rgba(255,255,255,.06) 36%,
          transparent 64%
        ),
        radial-gradient(
          ellipse at 80% 100%,
          rgba(255,255,255,.12),
          transparent 52%
        ),
        rgba(255,255,255,.045);

      box-shadow:
        inset 0 1.5px 3px rgba(255,255,255,.48),
        inset 0 -1px 3px rgba(255,255,255,.10);

      -webkit-backdrop-filter: var(--filter, none);
      backdrop-filter: var(--filter, none);

      opacity: var(--material, 1);

      transform:
        translateY(var(--gesture-offset, 0px))
        scale(var(--sx, .75), var(--sy, .95));

      transition:
        transform var(--duration, 230ms)
        cubic-bezier(.22,1,.36,1);

      will-change: transform;
    }

    #aero-rc01[data-symbol="hand"]
    #aero-rc01-glass {
      --gesture-offset: 3px;
    }

    #aero-rc01[data-pressed="true"]
    #aero-rc01-glass {
      transition-duration: 95ms;
    }

    #aero-rc01-glyph {
      position: absolute;
      top: -10px;
      left: -10px;
      width: 20px;
      height: 20px;

      overflow: visible;
      color: rgba(255,255,255,.96);

      filter:
        drop-shadow(0 .5px .75px rgba(0,0,0,.65));
    }

    #aero-rc01-glyph > g {
      visibility: hidden;
      opacity: 0;
    }

    @keyframes aero-rc02-gesture {
      from { opacity: .5; }
      to { opacity: 1; }
    }

    ${[
      'dot', 'hand', 'grab',
      'grabbing', 'text', 'blocked'
    ].map(name => `
      #aero-rc01[data-symbol="${name}"]
      #aero-rc01-glyph > g.${name} {
        visibility: visible;
        opacity: 1;
        animation:
          aero-rc02-gesture 100ms ease-out both;
      }
    `).join('')}

    @media (prefers-reduced-motion: reduce),
           (forced-colors: active),
           (pointer: coarse),
           (hover: none) {

      #aero-rc01 {
        display: none !important;
      }

      html.aero-rc01-active,
      html.aero-rc01-active *,
      html.aero-rc01-active *::before,
      html.aero-rc01-active *::after {
        cursor: revert !important;
      }
    }
  `;

  document.head.appendChild(style);

  // =========================================
  // 03 / RENDERING LAYERS
  // =========================================

  const cursor = document.createElement('div');

  cursor.id = 'aero-rc01';
  cursor.setAttribute('aria-hidden', 'true');

  cursor.innerHTML = `
    <div id="aero-rc01-motion">
      <div id="aero-rc02-pointer-motion">
        <div id="aero-rc01-glass"></div>
      </div>
    </div>

    <svg id="aero-rc01-glyph"
         viewBox="0 0 24 24"
         fill="none"
         stroke="currentColor"
         stroke-width="1.45"
         stroke-linecap="round"
         stroke-linejoin="round">

      <g class="dot">
        <circle cx="12" cy="12" r="1.8"
                fill="currentColor"
                stroke="none"/>
      </g>

      <g class="hand"
         transform="translate(4.18 9.96) scale(.68)"
         fill="rgba(255,255,255,.10)"
         stroke-width="1.65">

        <path d="
          M9.5 13V5
          Q9.5 3 11.5 3
          Q13.5 3 13.5 5
          V10
          Q15.5 8 17 10
          Q19 9 20 12
          V16
          Q20 22 14 23
          H11
          Q7 22 4 17
          L2 14
          Q1 12 3 11.5
          Q5 11 7 14
          L9.5 16Z"/>
      </g>

      <g class="grab"
         transform="translate(2.4 2.4) scale(.8)"
         fill="rgba(255,255,255,.10)"
         stroke-width="1.65">

        <path d="
          M6 13V6
          Q6 4 8 4
          Q10 4 10 6
          V10V3
          Q10 1 12 1
          Q14 1 14 3
          V10V4
          Q14 2 16 2
          Q18 2 18 4
          V11V7
          Q18 5 20 5
          Q22 5 22 7
          V15
          Q22 22 15 23
          H12
          Q7 22 4 17
          L2 13
          Q1 10 3.5 10.5
          L6 13Z"/>
      </g>

      <g class="grabbing"
         transform="translate(2.4 2.4) scale(.8)"
         fill="rgba(255,255,255,.10)"
         stroke-width="1.65">

        <path d="
          M4 11V8
          Q4 5 7 5
          L9 6
          Q9 3 12 4
          L14 5
          Q16 3 18 6
          Q21 5 22 9
          V15
          Q22 22 15 23
          H12
          Q6 22 4 17
          L2 13
          Q1 10 4 11Z"/>

        <path d="M9 6V11 M14 5V10 M18 6V11"
              fill="none"
              stroke-opacity=".55"/>
      </g>

      <g class="text">
        <path d="M9 4H15 M12 4V20 M9 20H15"/>
      </g>

      <g class="blocked">
        <circle cx="12" cy="12" r="6"/>
        <path d="M8 8 L16 16"/>
      </g>
    </svg>
  `;

  document.body.appendChild(cursor);

  const motion = cursor.querySelector(
    '#aero-rc01-motion'
  );

  const pointerMotion = cursor.querySelector(
    '#aero-rc02-pointer-motion'
  );

  // =========================================
  // 04 / UNIFIED RUNTIME STATE
  // =========================================

  const state = {
    x: 0,
    y: 0,

    target: null,
    lastTarget: null,
    candidate: null,

    hitTest: false,
    dirty: true,

    mode: 'ambient',
    pressed: false,
    dragging: false,
    visible: false,
    inside: false,

    popup: null,
    frame: 0,

    renderedFrames: 0,
    pointerEvents: 0,
    scrollEvents: 0,
    fluidFrames: 0,
    pointerFrames: 0,

    previousY: window.scrollY,
    pendingDelta: 0,

    energy: 0,
    energyVelocity: 0,

    direction: 0,
    directionVelocity: 0,

    drive: 0,
    driveDirection: 0,

    lastInput: 0,
    lastFrame: 0,
    peakEnergy: 0
  };

  const pm = {
    x: 0,
    y: 0,

    vx: 0,
    vy: 0,

    targetX: 0,
    targetY: 0,

    previousX: 0,
    previousY: 0,

    lastInput: 0,
    lastFrame: 0,

    energy: 0,
    peakEnergy: 0
  };

  const cache = {
    position: '',
    motion: '',
    pointerMotion: '',
    shape: ''
  };

  // =========================================
  // 05 / INTERACTION RESOLVER
  // =========================================

  function element(node) {
    return node instanceof Element
      ? node
      : null;
  }

  function normalize(mode) {
    const name = aliases[mode] || mode;

    return Object.hasOwn(modes, name)
      ? name
      : 'ambient';
  }

  function controlOwner(node) {
    return node?.closest(
      'input, textarea, select'
    ) || node?.closest('label')?.control || null;
  }

  function popupOwner(node) {
    const control = controlOwner(node);

    return control?.matches(POPUP)
      ? control
      : null;
  }

  function unsupported(node) {
    return Boolean(node?.closest(UNSUPPORTED));
  }

  function classify(node) {
    if (!node) return 'ambient';

    const control = controlOwner(node);

    if (
      node.closest(':disabled,[aria-disabled="true"]') ||
      control?.disabled
    ) return 'disabled';

    if (control) {
      if (control.matches('select')) {
        return 'select';
      }

      if (control.matches(POPUP)) {
        return control.matches(
          'input[type="color"],input[type="file"]'
        ) ? 'action' : 'calendar';
      }

      if (control.matches('input[type="range"]')) {
        return 'drag';
      }

      if (control.matches(`
        input[type="checkbox"],
        input[type="radio"],
        input[type="button"],
        input[type="submit"],
        input[type="reset"],
        input[type="image"]
      `)) return 'action';

      return 'text';
    }

    if (node.closest(
      '[contenteditable]:not([contenteditable="false"])'
    )) return 'text';

    const explicit = node.closest('[data-cursor]');

    if (explicit) {
      return normalize(explicit.dataset.cursor);
    }

    for (const binding of bindings) {
      if (node.closest(binding.selector)) {
        return binding.mode;
      }
    }

    if (node.closest(
      '[role="combobox"],[role="option"]'
    )) return 'select';

    if (node.closest('[role="slider"]')) {
      return 'drag';
    }

    if (node.closest(ACTION)) return 'action';

    if (node.closest(`
      [draggable="true"],
      [data-draggable="true"],
      .cursor-grab,
      .cursor-grabbing
    `)) return 'drag';

    return 'ambient';
  }

  function applyShape(force = false) {
    const [w, h, symbol] = modes[state.mode];

    const compression =
      state.pressed && !state.dragging
        ? config.pressScale
        : 1;

    const sx = w / 56 * compression;
    const sy = h / 40 * compression;

    const signature = [
      sx, sy, symbol,
      state.mode,
      config.duration,
      config.material,
      state.pressed
    ].join(':');

    if (!force && signature === cache.shape) {
      return;
    }

    cache.shape = signature;

    cursor.style.setProperty('--sx', sx);
    cursor.style.setProperty('--sy', sy);

    cursor.style.setProperty(
      '--duration',
      `${config.duration}ms`
    );

    cursor.style.setProperty(
      '--material',
      config.material
    );

    cursor.dataset.symbol = symbol;
    cursor.dataset.mode = state.mode;
    cursor.dataset.pressed = String(state.pressed);
  }

  function motionEligible() {
    return (
      media.matches &&
      state.inside &&
      !state.popup &&
      !state.pressed &&
      !state.dragging &&
      !['text', 'grabbing', 'blocked'].includes(
        modes[state.mode][2]
      )
    );
  }

  // =========================================
  // 06 / SHARED SPRING SOLVER
  // =========================================

  function spring(value, velocity, target, dt) {
    const omega = Math.max(1, physics.frequency);

    const zeta = Math.min(
      .99,
      Math.max(.1, physics.damping)
    );

    const wd =
      omega * Math.sqrt(1 - zeta * zeta);

    const a = value - target;

    const b =
      (velocity + zeta * omega * a) / wd;

    const decay =
      Math.exp(-zeta * omega * dt);

    const cos = Math.cos(wd * dt);
    const sin = Math.sin(wd * dt);

    const wave = a * cos + b * sin;

    return [
      target + decay * wave,

      decay * (
        -zeta * omega * wave +
        wd * (-a * sin + b * cos)
      )
    ];
  }

  // =========================================
  // 07 / FLUID SCROLL PHYSICS
  // =========================================

  function resetFluid() {
    Object.assign(state, {
      pendingDelta: 0,
      energy: 0,
      energyVelocity: 0,

      direction: 0,
      directionVelocity: 0,

      drive: 0,
      driveDirection: 0,

      lastInput: 0,
      lastFrame: 0
    });

    if (cache.motion !== 'none') {
      motion.style.transform = 'none';
      cache.motion = 'none';
    }
  }

  function paintFluid() {
    const energy = Math.max(
      0,
      Math.min(1.08, state.energy)
    );

    const direction = Math.max(
      -1,
      Math.min(1, state.direction)
    );

    const sx =
      1 - physics.compression * energy;

    const sy =
      1 + physics.elongation * energy;

    const offset =
      direction * physics.displacement;

    const transform =
      `translate3d(0,${offset.toFixed(3)}px,0) ` +
      `scale(${sx.toFixed(4)},${sy.toFixed(4)})`;

    if (cache.motion !== transform) {
      motion.style.transform = transform;
      cache.motion = transform;
    }
  }

  function advanceFluid(now) {
    if (!physics.enabled || !motionEligible()) {
      resetFluid();
      return false;
    }

    if (
      !state.pendingDelta &&
      !state.lastInput &&
      !state.energy &&
      !state.energyVelocity
    ) return false;

    const dt = state.lastFrame
      ? Math.min(
          .05,
          Math.max(.001, (now - state.lastFrame) / 1000)
        )
      : 1 / 60;

    state.lastFrame = now;

    if (state.pendingDelta !== 0) {
      const delta = state.pendingDelta;
      state.pendingDelta = 0;

      const velocity =
        Math.abs(delta) / Math.max(dt * 1000, 8);

      const normalized = Math.min(
        1,
        velocity / Math.max(.1, physics.fullSpeed)
      );

      state.drive = Math.pow(
        normalized,
        physics.sensitivity
      );

      state.driveDirection =
        Math.sign(delta) * state.drive;

      state.lastInput = now;

      state.peakEnergy = Math.max(
        state.peakEnergy,
        state.drive
      );
    }

    const elapsed = now - state.lastInput;

    const envelope = Math.exp(
      -Math.max(0, elapsed - physics.hold) /
      Math.max(1, physics.decay)
    );

    const energyTarget =
      state.drive * envelope;

    const directionTarget =
      state.driveDirection * envelope;

    [
      state.energy,
      state.energyVelocity
    ] = spring(
      state.energy,
      state.energyVelocity,
      energyTarget,
      dt
    );

    [
      state.direction,
      state.directionVelocity
    ] = spring(
      state.direction,
      state.directionVelocity,
      directionTarget,
      dt
    );

    paintFluid();

    state.fluidFrames++;

    const moving =
      energyTarget > .004 ||
      Math.abs(state.energy) > .004 ||
      Math.abs(state.energyVelocity) > .025 ||
      Math.abs(state.direction) > .004 ||
      Math.abs(state.directionVelocity) > .025 ||
      state.pendingDelta !== 0;

    if (!moving) resetFluid();

    return moving;
  }

  // =========================================
  // 08 / DIRECTIONAL POINTER PHYSICS
  // =========================================

  function resetPointerMotion() {
    Object.assign(pm, {
      x: 0,
      y: 0,

      vx: 0,
      vy: 0,

      targetX: 0,
      targetY: 0,

      lastInput: 0,
      lastFrame: 0,

      energy: 0
    });

    if (cache.pointerMotion !== 'none') {
      pointerMotion.style.transform = 'none';
      cache.pointerMotion = 'none';
    }
  }

  function samplePointerMotion(event) {
    if (!pointerPhysics.enabled) return;

    const now = performance.now();
    const elapsed = now - pm.lastInput;

    if (pm.lastInput && elapsed < 100) {
      const dx = event.clientX - pm.previousX;
      const dy = event.clientY - pm.previousY;

      const distance = Math.hypot(dx, dy);

      if (distance > 0) {
        const speed =
          distance / Math.max(4, elapsed);

        const energy = Math.pow(
          Math.min(
            1,
            speed / Math.max(.1, pointerPhysics.fullSpeed)
          ),
          pointerPhysics.sensitivity
        );

        pm.targetX = dx / distance * energy;
        pm.targetY = dy / distance * energy;

        pm.peakEnergy = Math.max(
          pm.peakEnergy,
          energy
        );
      } else {
        return;
      }
    } else {
      pm.targetX = 0;
      pm.targetY = 0;
    }

    pm.previousX = event.clientX;
    pm.previousY = event.clientY;
    pm.lastInput = now;
  }

  function advancePointerMotion(now) {
    if (
      !pointerPhysics.enabled ||
      !motionEligible()
    ) {
      resetPointerMotion();
      return false;
    }

    if (!pm.lastInput && !pm.energy) {
      return false;
    }

    const dt = pm.lastFrame
      ? Math.min(
          .05,
          Math.max(.001, (now - pm.lastFrame) / 1000)
        )
      : 1 / 60;

    pm.lastFrame = now;

    const envelope = Math.exp(
      -Math.max(
        0,
        now - pm.lastInput - pointerPhysics.hold
      ) / Math.max(1, pointerPhysics.decay)
    );

    const targetX = pm.targetX * envelope;
    const targetY = pm.targetY * envelope;

    [pm.x, pm.vx] = spring(
      pm.x, pm.vx, targetX, dt
    );

    [pm.y, pm.vy] = spring(
      pm.y, pm.vy, targetY, dt
    );

    const length = Math.hypot(pm.x, pm.y);

    pm.energy = Math.min(1, length);

    // Scroll motion takes priority over
    // ordinary pointer deformation.

    const scrollPriority =
      1 - Math.min(1, Math.max(0, state.energy));

    const energy =
      pm.energy * scrollPriority ** 2;

    let transform = 'none';

    if (length > .001 && energy > .001) {
      const ux = pm.x / length;
      const uy = pm.y / length;

      const base =
        1 - pointerPhysics.compression * energy;

      const stretch = (
        pointerPhysics.elongation +
        pointerPhysics.compression
      ) * energy;

      const a = base + stretch * ux * ux;
      const b = stretch * ux * uy;
      const d = base + stretch * uy * uy;

      transform =
        `matrix(${a.toFixed(4)},` +
        `${b.toFixed(4)},` +
        `${b.toFixed(4)},` +
        `${d.toFixed(4)},0,0)`;
    }

    if (cache.pointerMotion !== transform) {
      pointerMotion.style.transform = transform;
      cache.pointerMotion = transform;
    }

    state.pointerFrames++;

    const moving =
      Math.hypot(targetX, targetY) > .003 ||
      length > .003 ||
      Math.hypot(pm.vx, pm.vy) > .025;

    if (!moving) {
  const lastInput = pm.lastInput;
  resetPointerMotion();
  pm.lastInput = lastInput;
}

    return moving;
  }

  // =========================================
  // 09 / SINGLE FRAME SCHEDULER
  // =========================================

  function paintPosition() {
    const transform =
      `translate3d(${state.x}px,${state.y}px,0)`;

    if (cache.position === transform) return;

    cursor.style.transform = transform;
    cache.position = transform;
  }

  function hide() {
    state.inside = false;
    state.visible = false;
    state.pressed = false;
    state.dragging = false;
    state.dirty = true;
    state.hitTest = false;

    cursor.dataset.visible = 'false';
    root.classList.remove('aero-rc01-active');

    cancelAnimationFrame(state.frame);

    state.frame = 0;

    resetFluid();
    resetPointerMotion();
  }

  function reveal() {
    if (state.visible) return;

    paintPosition();
    applyShape(true);

    state.visible = true;

    cursor.dataset.visible = 'true';
    root.classList.add('aero-rc01-active');
  }

  function render(now) {
    state.frame = 0;

    if (
      !media.matches ||
      !state.inside ||
      state.popup
    ) {
      hide();
      return;
    }

    if (state.hitTest) {
      state.candidate = document.elementFromPoint(
        state.x,
        state.y
      );

      state.hitTest = false;
      state.dirty = true;
    }

    if (state.dirty) {
      state.target = state.candidate;

      if (state.target) {
        state.lastTarget = state.target;
      }

      state.dirty = false;

      if (
        !state.target ||
        unsupported(state.target)
      ) {
        hide();
        return;
      }

      state.mode = state.dragging
        ? 'dragging'
        : classify(state.target);
    }

    paintPosition();
    applyShape();
    reveal();

    const fluidMoving = advanceFluid(now);

    const pointerMoving = advancePointerMotion(now);

    state.renderedFrames++;

    if (fluidMoving || pointerMoving) {
      schedule();
    }
  }

  function schedule() {
    if (
      !state.frame &&
      state.inside &&
      !state.popup &&
      media.matches
    ) {
      state.frame = requestAnimationFrame(render);
    }
  }

  // =========================================
  // 10 / POINTER AND SCROLL INPUT
  // =========================================

  function move(event) {
    if (
      event.pointerType !== 'mouse' ||
      !media.matches ||
      state.popup
    ) {
      hide();
      return;
    }

    const node = element(event.target);

    if (!node || unsupported(node)) {
      hide();
      return;
    }

    state.pointerEvents++;

    samplePointerMotion(event);

    state.inside = true;
    state.x = event.clientX;
    state.y = event.clientY;

    if (
      node !== state.candidate ||
      !state.visible
    ) {
      state.candidate = node;
      state.dirty = true;
    }

    schedule();
  }

  function down(event) {
    if (
      event.pointerType !== 'mouse' ||
      !media.matches
    ) return;

    const node = element(event.target);
    const popup = popupOwner(node);

    if (popup && !popup.disabled) {
      state.popup = popup;
      hide();
      return;
    }

    if (state.popup) {
      state.popup = null;
    }

    if (!node || unsupported(node)) {
      hide();
      return;
    }

    state.inside = true;
    state.x = event.clientX;
    state.y = event.clientY;

    state.candidate = node;
    state.pressed = event.button === 0;

    state.dragging =
      state.pressed &&
      classify(node) === 'drag';

    state.dirty = true;

    resetFluid();
    resetPointerMotion();

    schedule();
  }

  function up(event) {
    state.pressed = false;
    state.dragging = false;

    if (
      !state.inside ||
      state.popup ||
      event.pointerType !== 'mouse'
    ) return;

    state.x = event.clientX;
    state.y = event.clientY;

    state.hitTest = true;
    state.dirty = true;

    schedule();
  }

  function scroll() {
    const y = window.scrollY;
    const delta = y - state.previousY;

    state.previousY = y;

    if (!state.inside || state.popup) return;

    state.hitTest = true;

    if (
      delta &&
      physics.enabled &&
      motionEligible()
    ) {
      state.scrollEvents++;
      state.pendingDelta += delta;
    }

    schedule();
  }

  function refreshTarget() {
    if (!state.inside || state.popup) return;

    state.hitTest = true;
    state.dirty = true;

    schedule();
  }

  function release() {
    state.popup = null;
    hide();
  }

  // =========================================
  // 11 / ACCESSIBILITY AND LIFECYCLE
  // =========================================

  const options = {
    signal,
    passive: true,
    capture: true
  };

  window.addEventListener(
    'pointermove', move, options
  );

  window.addEventListener(
    'pointerdown', down, options
  );

  window.addEventListener(
    'pointerup', up, options
  );

  window.addEventListener(
    'scroll', scroll, options
  );

  window.addEventListener(
    'resize', refreshTarget, options
  );

  window.addEventListener('pointerout', event => {
    if (!event.relatedTarget) hide();
  }, { signal });

  window.addEventListener(
    'pointercancel', hide, { signal }
  );

  window.addEventListener(
    'blur', hide, { signal }
  );

  window.addEventListener(
    'contextmenu', hide, { signal }
  );

  document.addEventListener('change', event => {
    if (event.target === state.popup) release();
  }, { signal });

  document.addEventListener('focusout', event => {
    if (event.target === state.popup) release();
  }, { signal });

  document.addEventListener('keydown', event => {
    if (event.key === 'Escape') release();

    if (event.key === 'Tab') hide();

    if (
      event.altKey &&
      event.shiftKey &&
      event.code === 'KeyO'
    ) {
      event.preventDefault();
      inspect();
      return;
    }

    const popup = popupOwner(
      element(event.target)
    );

    if (
      popup &&
      !popup.disabled &&
      ['Enter', ' ', 'ArrowDown', 'F4']
        .includes(event.key)
    ) {
      state.popup = popup;
      hide();
    }
  }, { signal });

  document.addEventListener(
    'visibilitychange', hide, { signal }
  );

  media.addEventListener(
    'change', hide, { signal }
  );

  const observer = new MutationObserver(() => {
    if (
      state.popup &&
      !state.popup.isConnected
    ) release();

    if (
      state.target &&
      !state.target.isConnected
    ) refreshTarget();
  });

  observer.observe(document.body, {
    childList: true,
    subtree: true
  });

  // =========================================
  // 12 / LIVE CONFIGURATION
  // =========================================

  function refresh() {
    const filter = optics.optics
      ? [
          optics.blur > 0
            ? `blur(${optics.blur}px)`
            : '',
          `contrast(${optics.contrast})`,
          `brightness(${optics.brightness})`,
          `saturate(${optics.saturation})`
        ].filter(Boolean).join(' ')
      : 'none';

    cursor.style.setProperty('--filter', filter);

    applyShape(true);

    if (!physics.enabled) resetFluid();

    if (!pointerPhysics.enabled) {
      resetPointerMotion();
    }

    refreshTarget();
  }

  // =========================================
  // 13 / MANUAL COMPONENT INTEGRATION
  // =========================================

  function bind(selector, mode) {
    document.querySelector(selector);

    bindings.unshift({
      selector,
      mode: normalize(mode)
    });

    refreshTarget();
  }

  function inspect() {
    const result = [];

    let node = state.lastTarget;

    const active = root.classList.contains(
      'aero-rc01-active'
    );

    root.classList.remove('aero-rc01-active');

    try {
      for (let i = 0; node && i < 9; i++) {
        result.push({
          tag: node.tagName,
          id: node.id,
          class: node.getAttribute('class'),
          role: node.getAttribute('role'),
          label: node.getAttribute('aria-label'),
          cursor: getComputedStyle(node).cursor,
          intent: node.dataset.cursor
        });

        node = node.parentElement;
      }
    } finally {
      if (active) {
        root.classList.add('aero-rc01-active');
      }
    }

    console.table(result);

    return result;
  }

  // =========================================
  // 14 / PUBLIC API
  // =========================================

  window.__aeroCursorRC01 = {
    version: 'RC-02',

    config,
    modes,
    optics,
    physics,
    pointerPhysics,

    refresh,
    bind,
    inspect,
    release,

    exportConfig() {
      return JSON.parse(JSON.stringify({
        version: 'Aero Cursor RC-02',
        cursor: config,
        modes,
        optics,
        physics,
        pointerPhysics
      }));
    },

    status() {
      return {
        version: 'RC-02',

        mode: state.mode,
        visible: state.visible,
        pressed: state.pressed,
        dragging: state.dragging,

        nativePopupLocked:
          Boolean(state.popup),

        pendingFrame:
          Boolean(state.frame),

        currentEnergy:
          +state.energy.toFixed(4),

        peakEnergy:
          +state.peakEnergy.toFixed(4),

        pointerEnergy:
          +pm.energy.toFixed(4),

        peakPointerEnergy:
          +pm.peakEnergy.toFixed(4),

        renderedFrames:
          state.renderedFrames,

        pointerEvents:
          state.pointerEvents,

        scrollEvents:
          state.scrollEvents,

        fluidRenderedFrames:
          state.fluidFrames,

        pointerPhysicsFrames:
          state.pointerFrames,

        schedulerCount: 1,

        reflectionEngineRemoved:
          !document.getElementById(
            'aero-surface-coupling-007'
          ),

        opticsEnabled:
          optics.optics,

        physicsEnabled:
          physics.enabled,

        pointerPhysicsEnabled:
          pointerPhysics.enabled,

        bindings: [...bindings]
      };
    },

    destroy() {
      hide();

      controller.abort();
      observer.disconnect();

      cursor.remove();
      style.remove();

      delete window.__aeroCursorRC01;

      console.info(
        '[AERO] RC-02 destroyed. Native cursor restored.'
      );
    }
  };

  refresh();

  console.info(
    '[AERO] Cursor RC-02 initialized.'
  );

  console.info(
    '[AERO] Adaptive Glass + Unified Motion'
  );

  console.info(
    '[AERO] Diagnostics: __aeroCursorRC01.status()'
  );
})();


  const installed = window.__aeroCursorRC01;

  if (!installed) {
    throw new Error('Aero cursor initialization failed.');
  }

  try {
(function installOrbital() {
  const previous = window.__aeroOrbit03;
  const previousSettings = previous
    ? { ...previous.settings }
    : {};

  previous?.destroy();

  const api = window.__aeroCursorRC01;
  const cursor = document.getElementById('aero-rc01');

  if (!api || !cursor) {
    throw new Error('Base cursor not installed.');
  }

  const controller = new AbortController();
  const { signal } = controller;

  const settings = {
    enabled: true,
    threshold: 8,
    elongation: 0.30,
    compression: 0.22,
    fullSpeed: 0.65,
    sensitivity: 0.7,
    response: 85,
    ...previousSettings
  };

  delete settings.threshold;

  const media = matchMedia(
    '(pointer: fine) and (hover: hover) and ' +
    '(prefers-reduced-motion: no-preference) and ' +
    '(forced-colors: none)'
  );

  const style = document.createElement('style');

  style.id = 'aero-orbit-041-style';

  style.textContent = `
    #aero-rc01:is(
      [data-orbit-phase="pressed"],
      [data-orbit-phase="dragging"]
    ) #aero-rc01-glass {
      transform: scale(
        var(--orbit-sx, .928571),
        var(--orbit-sy, .95)
      );

      transition:
        transform var(--orbit-response, 85ms)
        cubic-bezier(.22,1,.36,1);
    }

    #aero-rc01:is(
      [data-orbit-phase="pressed"],
      [data-orbit-phase="dragging"]
    ) #aero-rc01-glyph > g {
      visibility: hidden !important;
      opacity: 0 !important;
      animation: none !important;
    }

    #aero-rc01:is(
      [data-orbit-phase="pressed"],
      [data-orbit-phase="dragging"]
    ) #aero-rc01-glyph > g.grabbing {
      visibility: visible !important;
      opacity: 1 !important;
      animation: none !important;
    }
  `;

  document.head.appendChild(style);

  const state = {
    phase: 'idle',
    pointerId: null,
    stage: null,
    startX: 0,
    startY: 0,
    previousX: 0,
    previousTime: 0,
    velocity: 0,
    energy: 0,
    peakEnergy: 0,
    presses: 0,
    drags: 0,
    releases: 0,
    clicks: 0,
    captures: 0,
    motionUpdates: 0
  };

  let timer = 0;
  let lastTransform = '';

  function phase(value) {
    state.phase = value;

    if (value === 'idle') {
      delete cursor.dataset.orbitPhase;
    } else {
      cursor.dataset.orbitPhase = value;
    }
  }

  function paint() {
    const energy = Math.max(
      0, Math.min(1, state.energy)
    );

    const sx =
      (52 / 56) *
      (1 + settings.elongation * energy);

    const sy =
      (38 / 40) *
      (1 - settings.compression * energy);

    const signature =
      `${sx.toFixed(4)}:${sy.toFixed(4)}`;

    if (signature === lastTransform) return;

    lastTransform = signature;

    cursor.style.setProperty(
      '--orbit-sx', sx.toFixed(4)
    );

    cursor.style.setProperty(
      '--orbit-sy', sy.toFixed(4)
    );

    state.motionUpdates++;
  }

  function reset() {
    clearTimeout(timer);
    timer = 0;

    state.pointerId = null;
    state.stage = null;
    state.velocity = 0;
    state.energy = 0;
    state.previousTime = 0;

    lastTransform = '';

    phase('idle');

    cursor.style.removeProperty('--orbit-sx');
    cursor.style.removeProperty('--orbit-sy');
  }

  function down(event) {
    if (
      !settings.enabled ||
      !media.matches ||
      event.pointerType !== 'mouse' ||
      event.button !== 0 ||
      !(event.target instanceof Element)
    ) return;

    const photo = event.target.closest(
      'button[aria-label^="Focus "], ' +
      'button[data-departure-shell]'
    );

    const stage = photo?.closest(
      '#destination-track, .departure-stage'
    );

    if (
      !photo ||
      !stage ||
      !event.isPrimary ||
      photo.disabled ||
      photo.closest('[inert]') ||
      photo.getAttribute('aria-disabled') === 'true' ||
      stage.closest('[aria-busy="true"]')
    ) return;

    if (
      stage.matches('.departure-stage') &&
      stage.querySelectorAll(
        'button[data-departure-shell]'
      ).length < 2
    ) return;

    reset();

    state.pointerId = event.pointerId;
    state.stage = stage;
    state.startX = event.clientX;
    state.startY = event.clientY;
    state.previousX = event.clientX;
    state.previousTime = performance.now();

    state.presses++;

    // Closed grabbing hand appears immediately.
    phase('pressed');

    paint();
  }

  function move(event) {
    if (
      state.pointerId === null ||
      event.pointerId !== state.pointerId
    ) return;

    if (
      !settings.enabled ||
      !media.matches ||
      !state.stage?.isConnected ||
      !(event.buttons & 1)
    ) {
      reset();
      return;
    }

    const dx = event.clientX - state.startX;
    const dy = event.clientY - state.startY;

    const now = performance.now();

    const dt = Math.max(
      4, now - state.previousTime
    );

    const speed =
      Math.abs(
        event.clientX - state.previousX
      ) / dt;

    const alpha = 1 - Math.exp(-dt / 45);

    state.velocity +=
      (speed - state.velocity) * alpha;

    state.previousX = event.clientX;
    state.previousTime = now;

    const actualDragging = Boolean(
      state.stage.closest('[data-dragging]') ||
      state.stage.querySelector('[data-dragging]')
    );

    if (state.phase === 'pressed') {

      if (
        state.stage.matches('.departure-stage') &&
        !actualDragging &&
        Math.abs(dy) > 10 &&
        Math.abs(dy) > Math.abs(dx)
      ) {
        reset();
        return;
      }

      if (!actualDragging) return;

      state.drags++;
      phase('dragging');

    } else if (!actualDragging) {
      reset();
      return;
    }

    state.energy = Math.pow(
      Math.min(
        1,
        state.velocity /
        Math.max(.1, settings.fullSpeed)
      ),
      settings.sensitivity
    );

    state.peakEnergy = Math.max(
      state.peakEnergy,
      state.energy
    );

    paint();

    clearTimeout(timer);

    timer = setTimeout(() => {
      timer = 0;
      state.velocity = 0;
      state.energy = 0;

      if (state.phase === 'dragging') {
        paint();
      }
    }, 90);
  }

  function finish(event) {
    if (
      state.pointerId === null ||
      event.pointerId !== state.pointerId
    ) return;

    if (state.phase === 'dragging') {
      state.releases++;
    } else if (
      state.phase === 'pressed' &&
      event.type === 'pointerup'
    ) {
      state.clicks++;
    }

    reset();
  }

  const options = {
    capture: true,
    passive: true,
    signal
  };

  window.addEventListener(
    'pointerdown', down, options
  );

  window.addEventListener(
    'pointermove', move, {
      capture: false,
      passive: true,
      signal
    }
  );

  for (const event of [
    'pointerup',
    'pointercancel',
    'lostpointercapture'
  ]) {
    window.addEventListener(
      event, finish, options
    );
  }

  window.addEventListener(
    'gotpointercapture',
    event => {
      if (event.pointerId === state.pointerId) {
        state.captures++;
      }
    },
    options
  );

  window.addEventListener(
    'pointerout',
    event => {
      if (!event.relatedTarget) {
        reset();
        return;
      }

      if (
        state.phase === 'pressed' &&
        state.stage?.matches('.departure-stage') &&
        event.target instanceof Node &&
        state.stage.contains(event.target) &&
        event.relatedTarget instanceof Node &&
        !state.stage.contains(event.relatedTarget)
      ) reset();
    },
    { signal }
  );

  window.addEventListener(
    'blur', reset, { signal }
  );

  window.addEventListener(
    'contextmenu', reset, { signal }
  );

  document.addEventListener(
    'visibilitychange', reset, { signal }
  );

  media.addEventListener(
    'change', reset, { signal }
  );

  function refresh() {
    cursor.style.setProperty(
      '--orbit-response',
      `${settings.response}ms`
    );

    lastTransform = '';

    if (!settings.enabled) {
      reset();
    } else if (state.phase !== 'idle') {
      paint();
    }
  }

  const originalDestroy = api.destroy;

  function destroy() {
    controller.abort();

    reset();
    style.remove();

    cursor.style.removeProperty(
      '--orbit-response'
    );

    if (api.destroy === combinedDestroy) {
      api.destroy = originalDestroy;
    }

    delete window.__aeroOrbit03;
  }

  function combinedDestroy() {
    destroy();
    originalDestroy.call(api);
  }

  api.destroy = combinedDestroy;

  window.__aeroOrbit03 = {
    settings,
    refresh,
    destroy,

    status() {
      return {
        version: 'RC-04.1',
        phase: state.phase,
        enabled: settings.enabled,
        presses: state.presses,
        clicks: state.clicks,
        drags: state.drags,
        releases: state.releases,
        pointerCaptures: state.captures,
        currentEnergy: +state.energy.toFixed(4),
        peakEnergy: +state.peakEnergy.toFixed(4),
        motionUpdates: state.motionUpdates,
        recoveryTimerPending: Boolean(timer),
        additionalFrameSchedulers: 0
      };
    }
  };

  refresh();

  console.info('[AERO] RC-04.1 initialized.');
})();
  } catch (error) {
    installed.destroy();
    throw error;
  }

  return function cleanup() {
    if (window.__aeroCursorRC01 === installed) {
      installed.destroy();
    }
  };
}
