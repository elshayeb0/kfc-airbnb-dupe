'use client';

import { Canvas, useFrame, useLoader, useThree } from '@react-three/fiber';
import { Component, Suspense, useEffect, useRef, type ReactElement, type ReactNode, type RefObject } from 'react';
import { BackSide, SRGBColorSpace, TextureLoader, type Mesh } from 'three';

interface SceneProps {
  marker: RefObject<HTMLDivElement | null>;
  progress: RefObject<number>;
  onReady: (ready: boolean) => void;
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

function Planet({ marker, progress, onReady }: SceneProps): ReactElement {
  const earth = useRef<Mesh>(null);
  const offset = useRef({ x: 0, y: 0 });
  const { invalidate, gl } = useThree();
  const texture = useLoader(TextureLoader, '/art/earth-map.webp', (loader: TextureLoader): void => { loader.setCrossOrigin('anonymous'); });

  useEffect((): (() => void) => {
    const node = marker.current;
    const hero = node?.closest('.aero-hero');
    if (!node || !hero) return (): void => {};
    const move = (event: Event): void => {
      if (!(event instanceof PointerEvent) || event.pointerType !== 'mouse') return;
      const bounds = hero.getBoundingClientRect();
      offset.current = { x: (event.clientX - bounds.left) / bounds.width - .5, y: (event.clientY - bounds.top) / bounds.height - .5 };
      invalidate();
    };
    const reset = (): void => { offset.current = { x: 0, y: 0 }; invalidate(); };
    const loss = (): void => { onReady(false); };
    const restore = (): void => { onReady(true); invalidate(); };
    const onOrbitScroll = (): void => { invalidate(); };
    onReady(true);
    hero.addEventListener('pointermove', move, { passive: true });
    hero.addEventListener('pointerleave', reset);
    node.addEventListener('aero:orbit-scroll', onOrbitScroll);
    gl.domElement.addEventListener('webglcontextlost', loss);
    gl.domElement.addEventListener('webglcontextrestored', restore);
    invalidate();
    return (): void => {
      onReady(false);
      hero.removeEventListener('pointermove', move);
      hero.removeEventListener('pointerleave', reset);
      node.removeEventListener('aero:orbit-scroll', onOrbitScroll);
      gl.domElement.removeEventListener('webglcontextlost', loss);
      gl.domElement.removeEventListener('webglcontextrestored', restore);
    };
  }, [gl, invalidate, marker, onReady]);

  useFrame(({ camera }): void => {
    if (earth.current) {
      earth.current.rotation.set(.28 - offset.current.y * .26, -1.8 + offset.current.x * .62 + progress.current * .7, -.09);
    }
    camera.position.z = 3.25 + progress.current * .6;
  });

  return <>
    <ambientLight color="#bed8ff" intensity={.65} />
    <directionalLight position={[3, 2, 1.35]} color="#ffe0ba" intensity={2.6} />
    <directionalLight position={[-2, -.8, -.6]} color="#6199ff" intensity={.26} />
    <mesh ref={earth}>
      <sphereGeometry args={[1, 56, 40]} /><meshStandardMaterial map={texture} map-colorSpace={SRGBColorSpace} roughness={.88} />
    </mesh>
    <mesh scale={1.024}>
      <sphereGeometry args={[1, 40, 32]} />
      <meshBasicMaterial color="#679ffc" side={BackSide} transparent opacity={.4} />
    </mesh>
  </>;
}

export default function EarthScene(props: SceneProps): ReactElement {
  return <SceneBoundary><Canvas camera={{ fov: 40, position: [0, 0, 3.25] }} dpr={[1, 1.5]} frameloop="demand"
    gl={{ alpha: true, antialias: true, powerPreference: 'low-power' }}>
    <Suspense fallback={null}><Planet {...props} /></Suspense>
  </Canvas></SceneBoundary>;
}
