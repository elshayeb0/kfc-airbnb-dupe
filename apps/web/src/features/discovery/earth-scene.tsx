'use client';

import { Canvas, useFrame, useLoader, useThree } from '@react-three/fiber';
import { Component, Suspense, useEffect, useRef, useState, type ReactElement, type ReactNode, type RefObject } from 'react';
import { PerspectiveCamera, SRGBColorSpace, TextureLoader, Vector3, type DirectionalLight, type Mesh, type MeshStandardMaterial } from 'three';

// The sun lights the upper-right limb from behind the night-facing globe.
const solarPosition: [number, number, number] = [1.1, 2.3, -3.8];
const solarVectorGlsl: string = `vec3(${solarPosition.join(', ')})`;

const atmosphereVertex = /* glsl */ `
  varying vec3 vWorldPosition;

  void main() {
    vWorldPosition = (
      modelMatrix * vec4(position, 1.0)
    ).xyz;

    gl_Position = projectionMatrix
      * modelViewMatrix
      * vec4(position, 1.0);
  }
`;

const atmosphereFragment = /* glsl */ `
  varying vec3 vWorldPosition;

  const float EARTH_RADIUS = 1.0;
  const float ATMOSPHERE_RADIUS = 1.08;
  const int SAMPLES = 12;

  void main() {
    vec3 rayOrigin = cameraPosition;
    vec3 rayDirection = normalize(
      vWorldPosition - rayOrigin
    );

    vec3 sunDirection = normalize(${solarVectorGlsl});

    float b = dot(rayOrigin, rayDirection);

    float outerDiscriminant =
      b * b
      - dot(rayOrigin, rayOrigin)
      + ATMOSPHERE_RADIUS * ATMOSPHERE_RADIUS;

    if (outerDiscriminant <= 0.0) discard;

    float outerRoot = sqrt(outerDiscriminant);
    float entry = max(0.0, -b - outerRoot);
    float exitDistance = -b + outerRoot;

    float innerDiscriminant =
      b * b
      - dot(rayOrigin, rayOrigin)
      + EARTH_RADIUS * EARTH_RADIUS;

    if (innerDiscriminant > 0.0) {
      exitDistance = min(
        exitDistance,
        -b - sqrt(innerDiscriminant)
      );
    }

    float rayLength = max(
      0.0, exitDistance - entry
    );

    float stepLength =
      rayLength / float(SAMPLES);

    vec3 accumulatedColor = vec3(0.0);
    float opticalDepth = 0.0;

    for (int i = 0; i < SAMPLES; i++) {
      float distanceAlongRay =
        entry + (float(i) + 0.5) * stepLength;

      vec3 samplePosition =
        rayOrigin + rayDirection * distanceAlongRay;

      float altitude = clamp(
        (length(samplePosition) - EARTH_RADIUS)
        / (ATMOSPHERE_RADIUS - EARTH_RADIUS),
        0.0,
        1.0
      );

      float density =
        exp(-altitude * 9.75)
        * (1.0 - smoothstep(0.72, 1.0, altitude));

      float sunAngle = dot(
        normalize(samplePosition),
        sunDirection
      );

      float daylight = smoothstep(
        -0.25, 0.65, sunAngle
      );

      float twilight =
        1.0 - smoothstep(
          0.05, 0.55, abs(sunAngle)
        );

      vec3 blue = vec3(0.012, 0.18, 0.95);
      vec3 warm = vec3(1.0, 0.38, 0.12);

      vec3 scatterColor = mix(
        blue, warm, twilight * 0.15 + smoothstep(0.25, 0.95, sunAngle) * 0.44
      );

      float grazing = pow(
          1.0 - abs(dot(
            normalize(samplePosition),
            rayDirection
          )),
          2.0
        );

        float sunlitRim = grazing * smoothstep(
          0.10, 0.90, sunAngle
        );

        scatterColor = mix(
          scatterColor,
          vec3(1.0, 0.88, 0.72),
          sunlitRim * 0.68
        );

        float contribution =
        density * stepLength
        * (0.06 + daylight * 0.94);

      accumulatedColor +=
        scatterColor * contribution;

      opticalDepth += contribution;
    }

    vec3 color = accumulatedColor
      / max(opticalDepth, 0.0001);

    float alpha =
      1.0 - exp(-opticalDepth * 3.65);


    // Art-directed atmospheric limb scattering.

    float impactRadius = sqrt(max(
      0.0,
      dot(rayOrigin, rayOrigin) - b * b
    ));

    vec3 closestPoint =
      rayOrigin - b * rayDirection;

    float limbSun = dot(
      normalize(closestPoint),
      sunDirection
    );

    float rimWidth =
      impactRadius < EARTH_RADIUS
        ? 0.0038
        : 0.009;

    float limbDistance =
      abs(impactRadius - EARTH_RADIUS)
      / rimWidth;

    float limb = exp(
      -limbDistance * limbDistance
    );

    float aeroLimbAlpha = limb * mix(
      0.68,
      0.97,
      smoothstep(-0.65, 0.40, limbSun)
    );

    vec3 limbColor = mix(
      vec3(0.008, 0.19, 1.2),
      vec3(0.028, 0.53, 1.65),
      smoothstep(-0.35, 0.65, limbSun)
    );
    float core = exp(-5.0 * limbDistance * limbDistance);
    limbColor = mix(limbColor, vec3(0.16, 0.74, 1.85), core * 0.66);

    float baseAlpha = clamp(alpha, 0.0, 0.45);

    float combinedAlpha =
      aeroLimbAlpha
      + baseAlpha * (1.0 - aeroLimbAlpha);

    vec3 combinedColor = (
      limbColor * aeroLimbAlpha
      + color * 0.95 * baseAlpha
        * (1.0 - aeroLimbAlpha)
    ) / max(combinedAlpha, 0.0001);

    gl_FragColor = vec4(
      combinedColor,
      combinedAlpha
    );


    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

interface SceneProps {
  marker: RefObject<HTMLDivElement | null>;
  progress: RefObject<number>;
  onReady: (ready: boolean) => void;
}

interface PlanetProps extends SceneProps {
  onPixelRatioChange: (ratio: number) => void;
}

class SceneBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }

  render(): ReactNode {
    return this.state.failed ? null : this.props.children;
  }
}


/** Grade the mapped ocean and terrain before applying geographic night emission. */
const configureEarthMaterial:
  MeshStandardMaterial['onBeforeCompile'] = (shader) => {

  shader.vertexShader = shader.vertexShader.replace(
    '#include <common>',
    `#include <common>
    varying vec3 vAeroWorldNormal;`
  );

  shader.vertexShader = shader.vertexShader.replace(
    '#include <begin_vertex>',
    `#include <begin_vertex>

    vAeroWorldNormal = normalize(
      mat3(modelMatrix) * normal
    );`
  );

  shader.fragmentShader = shader.fragmentShader.replace(
    '#include <common>',
    `#include <common>
    varying vec3 vAeroWorldNormal;`
  );

  shader.fragmentShader = shader.fragmentShader.replace(
    '#include <map_fragment>',
    `#include <map_fragment>

    // Cinematic grading of the geographic albedo.
    vec3 aeroAlbedo = diffuseColor.rgb;

    float aeroLuminance = dot(
      aeroAlbedo,
      vec3(0.2126, 0.7152, 0.0722)
    );

    // Normalize chroma so the dark Blue Marble seas still read as water.
    float aeroBlueDominance = (aeroAlbedo.b - max(aeroAlbedo.r, aeroAlbedo.g))
      / max(aeroAlbedo.b, 0.004);

    float aeroOcean =
      smoothstep(0.18, 0.58, aeroBlueDominance)
      * (1.0 - smoothstep(0.025, 0.12, aeroLuminance));

    // Compress the brightest terrain to retain relief under twilight fill.
    vec3 aeroLand = aeroAlbedo * vec3(0.74, 0.80, 0.87)
      / (1.0 + 1.65 * aeroLuminance);
    vec3 aeroWater = aeroAlbedo * vec3(0.78, 1.0, 1.42)
      + vec3(0.009, 0.052, 0.058);

    diffuseColor.rgb = mix(aeroLand, aeroWater, aeroOcean);`
  );

  shader.fragmentShader = shader.fragmentShader.replace(
    '#include <roughnessmap_fragment>',
    `#include <roughnessmap_fragment>
    roughnessFactor = mix(roughnessFactor, 0.69, aeroOcean);`
  );

  shader.fragmentShader = shader.fragmentShader.replace(
    '#include <lights_physical_fragment>',
    `#include <lights_physical_fragment>
    // The smooth sphere has no wave normals to break up a grazing reflection.
    material.specularF90 *= mix(1.0, 0.18, aeroOcean);`
  );

  shader.fragmentShader = shader.fragmentShader.replace(
    '#include <emissivemap_fragment>',
    `#include <emissivemap_fragment>

    vec3 aeroSunDirection = normalize(${solarVectorGlsl});

    float aeroSunAngle = dot(
      normalize(vAeroWorldNormal),
      aeroSunDirection
    );

    float aeroNightMask = 1.0 - smoothstep(
      -0.18,
       0.20,
       aeroSunAngle
    );

    totalEmissiveRadiance *= aeroNightMask;`
  );
};

const configureCloudOpacity: MeshStandardMaterial['onBeforeCompile'] = (shader) => {
  shader.fragmentShader = shader.fragmentShader.replace(
    '#include <alphamap_fragment>',
    `#ifdef USE_ALPHAMAP
    float coverage = texture2D(alphaMap, vAlphaMapUv).g;
    diffuseColor.a *= smoothstep(0.025, 0.62, coverage);
    #endif`
  );
};


interface OrbitalFrame {
  width: number;
  height: number;
  radius: number;
  centerX: number;
  centerY: number;
  desktop: boolean;
}

function applyOrbitalProjection(
  camera: PerspectiveCamera,
  frame: OrbitalFrame,
  progress: number
): void {
  const { width, height } = frame;

  const p = frame.desktop
    ? Math.max(0, Math.min(1, progress))
    : 0;

  const t = p * p * (3 - 2 * p);

  const endRadius = Math.min(
    width * .20,
    height * .26
  );

  const radius =
    frame.radius + (endRadius - frame.radius) * t;

  const centerX =
    frame.centerX
    + (width * .78 - frame.centerX) * t;

  const centerY =
    frame.centerY
    + (height * .40 - frame.centerY) * t
    - height * .10 * Math.sin(Math.PI * t);

  const distance = 3.25;

  const halfFov = Math.atan(
    height /
    (2 * radius * Math.sqrt(distance ** 2 - 1))
  );

  camera.setViewOffset(
    width,
    height,
    width / 2 - centerX,
    height / 2 - centerY,
    width,
    height
  );

  camera.setFocalLength(
    camera.getFilmHeight() /
    (2 * Math.tan(halfFov))
  );
}

function Planet({ marker, progress, onReady, onPixelRatioChange }: PlanetProps): ReactElement {
  const earth = useRef<Mesh>(null);
  const coolFill = useRef<DirectionalLight>(null);
  const offset = useRef({ x: 0, y: 0 });
  const dampedOffset = useRef({ x: 0, y: 0 });
  const orbitalFrame = useRef<OrbitalFrame | null>(null);
  const projectedProgress = useRef(-1);

  // Reuse projection vectors and cache the decorative DOM layer.
  const solarPoint = useRef(new Vector3());
  const solarFlare = useRef<HTMLElement | null>(null);
  const { invalidate, gl, camera, size } = useThree();

  // responsive planetary projection
  useEffect((): void => {
    if (!(camera instanceof PerspectiveCamera)) return;

    const width = size.width;
    const height = size.height;
    const node = marker.current;

    if (!node || width <= 0 || height <= 0) return;

    const horizon = getComputedStyle(node)
      .getPropertyValue('--aero-projection-horizon')
      .trim() === '1';

    const poster = node.closest('.aero-orbit')
      ?.querySelector('.aero-planet');

    camera.position.setZ(3.25);

    if (!horizon || !poster) {
      orbitalFrame.current = null;
      camera.setViewOffset(width, height, 0, 0, width, height);
      camera.clearViewOffset();
      camera.setFocalLength(
        camera.getFilmHeight() /
        (2 * Math.tan(40 * Math.PI / 360))
      );
      invalidate();
      return;
    }

    const frame = node.getBoundingClientRect();
    const target = poster.getBoundingClientRect();

    const radius = target.width / 2;

    if (radius <= 0) return;

    const centerX =
      target.left - frame.left + radius;

    const centerY =
      target.top - frame.top + target.height / 2;

    const projectionFrame: OrbitalFrame = {
      width,
      height,
      radius,
      centerX,
      centerY,
      desktop: window.matchMedia(
        '(min-width: 781px)'
      ).matches
    };

    orbitalFrame.current = projectionFrame;

    applyOrbitalProjection(
      camera,
      projectionFrame,
      progress.current
    );

    projectedProgress.current = progress.current;

    invalidate();
  }, [camera, size.width, size.height, marker, progress, invalidate]);

  /* Adaptive drawing-buffer resolution. */
  useEffect((): (() => void) => {
    let densityQuery: MediaQueryList | undefined;

    const update = (): void => {
      const width = size.width;
      const height = size.height;

      if (width <= 0 || height <= 0) return;

      const context = gl.getContext();

      if (context.isContextLost()) return;

      const native = window.devicePixelRatio || 1;
      const pixelBudget = 4_000_000;

      const renderbufferLimit = context.getParameter(
        context.MAX_RENDERBUFFER_SIZE
      ) as number;

      const viewportLimits = context.getParameter(
        context.MAX_VIEWPORT_DIMS
      ) as Int32Array;

      const dimensionLimit = Math.min(
        gl.capabilities.maxTextureSize,
        renderbufferLimit
      );

      const ratio = Math.min(
        native,
        1.5,
        Math.sqrt(pixelBudget / (width * height)),
        dimensionLimit / width,
        dimensionLimit / height,
        (viewportLimits[0] ?? dimensionLimit) / width,
        (viewportLimits[1] ?? dimensionLimit) / height
      );

      if (Number.isFinite(ratio) && ratio > 0) {
        onPixelRatioChange(ratio);
      }
    };

    const watchDensity = (): void => {
      densityQuery?.removeEventListener(
        'change', watchDensity
      );

      densityQuery = window.matchMedia(
        '(resolution: ' +
        (window.devicePixelRatio || 1) +
        'dppx)'
      );

      densityQuery.addEventListener(
        'change', watchDensity
      );

      update();
    };

    watchDensity();

    window.addEventListener('resize', update);
    gl.domElement.addEventListener('webglcontextrestored', update);

    return (): void => {
      densityQuery?.removeEventListener(
        'change', watchDensity
      );

      window.removeEventListener('resize', update);
      gl.domElement.removeEventListener('webglcontextrestored', update);
    };
  }, [gl, onPixelRatioChange, size.width, size.height]);
  // One Suspense batch avoids sequential texture loading.
  const [texture, clouds, night] = useLoader(
    TextureLoader,
    [
      '/art/earth-surface.jpg',
      '/art/earth-clouds.jpg',
      '/art/earth-night.jpg'
    ],
    (loader: TextureLoader): void => {
      loader.setCrossOrigin('anonymous');
    }
  );

  if (!texture || !clouds || !night) {
    throw new Error('Earth texture batch is incomplete');
  }

  useEffect((): void => {
    const anisotropy = Math.min(
      8,
      gl.capabilities.getMaxAnisotropy()
    );

    for (const map of [texture, clouds, night]) {
      if (map.anisotropy !== anisotropy) {
        map.anisotropy = anisotropy;
        map.needsUpdate = true;
      }
    }

    invalidate();
  }, [gl, texture, clouds, night, invalidate]);


  useEffect((): (() => void) => {
    const node = marker.current;
    const stage = node?.closest('.aero-discovery-stage');
    if (!node || !stage) return (): void => {};

    const flare = node.closest('.aero-orbit')
      ?.querySelector<HTMLElement>('.aero-orbit-flare');

    solarFlare.current = flare ?? null;

    const move = (event: Event): void => {
      if (!(event instanceof PointerEvent) || event.pointerType !== 'mouse') return;
      const x = event.clientX / Math.max(1, window.innerWidth) - .5;
      const y = event.clientY / Math.max(1, window.innerHeight) - .5;

      offset.current = {
        x: Math.max(-.5, Math.min(.5, x)),
        y: Math.max(-.5, Math.min(.5, y))
      };
      invalidate();
    };
    const reset = (): void => { offset.current = { x: 0, y: 0 }; invalidate(); };
    const loss = (): void => { onReady(false); };
    const restore = (): void => { onReady(true); invalidate(); };
    const onOrbitScroll = (): void => { invalidate(); };
    onReady(true);
    stage.addEventListener('pointermove', move, { passive: true });
    stage.addEventListener('pointerleave', reset);
    window.addEventListener('blur', reset);
    node.addEventListener('aero:orbit-scroll', onOrbitScroll);
    gl.domElement.addEventListener('webglcontextlost', loss);
    gl.domElement.addEventListener('webglcontextrestored', restore);
    invalidate();
    return (): void => {
      onReady(false);

      flare?.style.removeProperty('--aero-live-solar-transform');
      flare?.removeAttribute('data-solar-projected');
      solarFlare.current = null;

      stage.removeEventListener('pointermove', move);
      stage.removeEventListener('pointerleave', reset);
      window.removeEventListener('blur', reset);
      node.removeEventListener('aero:orbit-scroll', onOrbitScroll);
      gl.domElement.removeEventListener('webglcontextlost', loss);
      gl.domElement.removeEventListener('webglcontextrestored', restore);
    };
  }, [gl, invalidate, marker, onReady]);

  useFrame(({ camera }, delta): void => {
    const dt = Math.min(Math.max(delta, 0), .05);

    const damping = 1 - Math.exp(-7.5 * dt);

    const current = dampedOffset.current;
    const target = offset.current;

    current.x += (target.x - current.x) * damping;
    current.y += (target.y - current.y) * damping;

    const remaining = Math.hypot(
      target.x - current.x,
      target.y - current.y
    );

    if (remaining > .0005) {
      invalidate();
    } else {
      current.x = target.x;
      current.y = target.y;
    }

    const p = progress.current;

    // Cinematic arrival-to-discovery lighting.
    const lightingProgress = Math.max(0, Math.min(1, p));

    const lightingEase =
      lightingProgress * lightingProgress
      * (3 - 2 * lightingProgress);

    if (coolFill.current) {
      const arrival = 1 - lightingEase;

      coolFill.current.intensity =
        1.35 + 0.22 * arrival;

      coolFill.current.position.set(
        -2.0 + 1.35 * arrival,
         1.4 + 0.8 * arrival,
         1.4 + 1.0 * arrival
      );
    }

    if (earth.current) {
      // Drift from the North Atlantic opening to the existing Discovery pose.
      earth.current.rotation.set(
        -.33 - .12 * p - current.y * .18,
        -1.43 + .33 * p + current.x * .42,
        -.06 - .03 * p
      );
    }

    const frame = orbitalFrame.current;

    if (
      frame &&
      camera instanceof PerspectiveCamera &&
      projectedProgress.current !== p
    ) {
      applyOrbitalProjection(camera, frame, p);
      projectedProgress.current = p;
    }

    // Project an art-directed solar tangent point through the
    // same camera that renders the planetary silhouette.
    //
    // Pointer response is optical parallax, independent of
    // the rotating geographic surface and fixed solar light.

    const flare = solarFlare.current;

    if (
      flare &&
      frame?.desktop &&
      camera instanceof PerspectiveCamera
    ) {
      const distance = camera.position.z;

      if (distance > 1 && frame.radius > 0) {
        const initialOffset = frame.width * .21;

        const baseAngle = Math.asin(
          Math.min(.95, initialOffset / frame.radius)
        );

        const opticalParallax =
          current.x * .045 + current.y * .025;

        const angle = baseAngle + opticalParallax;

        // Exact tangent circle of a unit sphere viewed
        // from an axis-aligned perspective camera.
        const tangentZ = 1 / distance;

        const tangentRadius = Math.sqrt(
          1 - tangentZ * tangentZ
        );

        camera.updateMatrixWorld();

        const point = solarPoint.current;

        point.set(
          tangentRadius * Math.sin(angle),
          tangentRadius * Math.cos(angle),
          tangentZ
        ).project(camera);

        const x = (point.x + 1) * frame.width / 2;
        const y = (1 - point.y) * frame.height / 2;

        // Measure projected radius without DOM layout reads.
        point.set(0, 0, 0).project(camera);

        const centerX = (point.x + 1) * frame.width / 2;
        const centerY = (1 - point.y) * frame.height / 2;

        const projectedRadius = Math.hypot(
          x - centerX,
          y - centerY
        );

        const scale = Math.max(
          .25,
          Math.min(1, projectedRadius / frame.radius)
        );

        const transform =
          `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0) scale(${scale.toFixed(3)})`;

        if (
          flare.style.getPropertyValue(
            '--aero-live-solar-transform'
          ) !== transform
        ) {
          flare.style.setProperty(
            '--aero-live-solar-transform',
            transform
          );

          flare.dataset.solarProjected = 'true';
        }
      }
    }
  });

  return <>
    <ambientLight color="#b8d1ff" intensity={.36} />
    <directionalLight position={solarPosition} color="#ffd3a1" intensity={1.7} />
    <directionalLight ref={coolFill} position={[-.65, 2.2, 2.4]} color="#7daeff" intensity={1.57} />
    <mesh ref={earth}>
      <sphereGeometry args={[1, 96, 64]} />
      <meshStandardMaterial
        map={texture}
        map-colorSpace={SRGBColorSpace}
        roughness={.84}
        emissive="#ffb361"
        emissiveMap={night}
        emissiveMap-colorSpace={SRGBColorSpace}
        onBeforeCompile={configureEarthMaterial}
        emissiveIntensity={4.5}
      />
      <mesh scale={1.009} renderOrder={1}>
        <sphereGeometry args={[1, 96, 64]} />
        <meshStandardMaterial
          color="#f1f5ff"
          emissive="#a8c2e4"
          emissiveIntensity={.08}
          alphaMap={clouds}
          onBeforeCompile={configureCloudOpacity}
          transparent
          opacity={.85}
          depthWrite={false}
          roughness={1}
        />
      </mesh>
    </mesh>
    <mesh scale={1.08} renderOrder={2}>
      <sphereGeometry args={[1, 96, 64]} />
      <shaderMaterial
        vertexShader={atmosphereVertex}
        fragmentShader={atmosphereFragment}
        transparent
        depthWrite={false}
        depthTest
      />
    </mesh>
  </>;
}

export default function EarthScene(props: SceneProps): ReactElement {
  // Canvas reapplies its DPR prop when it configures the root.
  const [pixelRatio, setPixelRatio] = useState(1);
  return <SceneBoundary><Canvas camera={{ fov: 40, position: [0, 0, 3.25] }} dpr={pixelRatio} frameloop="demand"
    gl={{ alpha: true, antialias: true, powerPreference: 'low-power', failIfMajorPerformanceCaveat: true }}>
    <Suspense fallback={null}><Planet {...props} onPixelRatioChange={setPixelRatio} /></Suspense>
  </Canvas></SceneBoundary>;
}
