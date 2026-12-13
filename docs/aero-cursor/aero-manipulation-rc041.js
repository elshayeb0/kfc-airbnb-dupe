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