'use client';

import { useEffect } from 'react';
import { useGSAP } from '@gsap/react';
import gsap from 'gsap';
import { ScrollTrigger } from 'gsap/ScrollTrigger';

gsap.registerPlugin(useGSAP, ScrollTrigger);

export function HomeChoreography(): null {
  // Chapter semantics remain independent of cinematic motion.
  useEffect(() => {
    const root = document.querySelector('.aero-home');

    if (!root) return;

    const links = Array.from(
      root.querySelectorAll<HTMLAnchorElement>(
        '.aero-chapter-nav a[href^="#"]'
      )
    );

    const chapters = links.flatMap(link => {
      const target = document.getElementById(
        link.hash.slice(1)
      );

      return target ? [{ link, target }] : [];
    });

    if (chapters.length === 0) return;

    let frame: number | null = null;
    let current: HTMLAnchorElement | undefined;

    const synchronize = (): void => {
      frame = null;

      const threshold = window.innerHeight * .35;
      let active = chapters[0]?.link;

      for (const chapter of chapters) {
        if (
          chapter.target.getBoundingClientRect().top
          <= threshold
        ) {
          active = chapter.link;
        }
      }

      // A compact footer may never cross the usual 35% threshold on tall screens.
      if (window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 2) {
        active = chapters.at(-1)?.link ?? active;
      }

      if (!active || active === current) return;

      current = active;

      for (const link of links) {
        if (link === active) {
          link.setAttribute('aria-current', 'location');
        } else {
          link.removeAttribute('aria-current');
        }
      }
    };

    const schedule = (): void => {
      if (frame === null) {
        frame = window.requestAnimationFrame(synchronize);
      }
    };

    window.addEventListener(
      'scroll', schedule, { passive: true }
    );

    window.addEventListener('resize', schedule);
    window.addEventListener('pageshow', schedule);

    const observer = new ResizeObserver(schedule);
    observer.observe(root);

    synchronize();

    return () => {
      window.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
      window.removeEventListener('pageshow', schedule);

      observer.disconnect();

      if (frame !== null) {
        window.cancelAnimationFrame(frame);
      }
    };
  }, []);

  useGSAP(() => {
    const root = document.querySelector('.aero-home');

    const stage = root?.querySelector<HTMLElement>(
      '.aero-discovery-stage'
    );

    const hero = stage?.querySelector<HTMLElement>(
      '.aero-hero'
    );

    const marker = stage?.querySelector<HTMLElement>(
      '.aero-globe-layer'
    );

    if (!root || !stage || !hero || !marker) return;

    const publish = (progress: number): void => {
      marker.dataset.orbitProgress = String(progress);

      marker.dispatchEvent(
        new Event('aero:orbit-scroll')
      );
    };

    const media = gsap.matchMedia();

    media.add(
      '(min-width: 781px) and (prefers-reduced-motion: no-preference)',
      () => {
        const heroLines = hero.querySelectorAll<HTMLElement>(
          '[data-aero-hero-line]'
        );

        const arrivalWords = hero.querySelectorAll<HTMLElement>(
          '[data-aero-arrival-word]:not(.aero-hero-emphasis)'
        );
        const arrivalEmphasis = hero.querySelector<HTMLElement>('.aero-hero-emphasis');
        const arrivalSupport = hero.querySelectorAll<HTMLElement>('[data-aero-hero-support]');
        const cometPath = hero.querySelector<SVGPathElement>('[data-aero-comet-path]');
        const comet = hero.querySelector<SVGCircleElement>('[data-aero-comet]');
        const horizon = stage.querySelector(
          '.aero-stage-horizon'
        );

        // Independent entrance, nested inside scroll targets.
        if (window.scrollY < 8) {
          const entrance = gsap.timeline();
          if (arrivalWords.length) entrance.fromTo(arrivalWords, { yPercent: 20, rotation: -3 }, {
            yPercent: 0,
            rotation: 0,
            duration: .72,
            stagger: .08,
            ease: 'power3.out',
            clearProps: 'transform'
          });

          if (arrivalEmphasis) {
            entrance.fromTo(arrivalEmphasis, { xPercent: -7, yPercent: 13, rotation: 2 }, {
              xPercent: 0,
              yPercent: 0,
              rotation: 0,
              duration: .92,
              ease: 'back.out(1.3)',
              clearProps: 'transform'
            }, .13);
          }

          if (arrivalSupport.length) entrance.fromTo(arrivalSupport, { y: 9, opacity: .74 }, {
            y: 0, opacity: 1, duration: .53, stagger: .055, ease: 'power2.out', clearProps: 'transform,opacity',
          }, .26);

          if (cometPath && comet) {
            const distance: number = cometPath.getTotalLength();
            const travel = { progress: .48 };
            entrance.to(travel, {
              progress: 1,
              duration: 1.15,
              ease: 'power2.out',
              onUpdate: (): void => {
                const point: DOMPoint = cometPath.getPointAtLength(distance * travel.progress);
                comet.setAttribute('cx', String(point.x));
                comet.setAttribute('cy', String(point.y));
              },
            }, .12);
          }
        }

        const clock = { value: 0 };
        const timeline = gsap.timeline({ paused: true });

        timeline.to(clock, {
          value: 1,
          duration: 1,
          ease: 'none'
        }, 0);

        const first = heroLines[0];
        const second = heroLines[1];

        if (first && second) {
          timeline.to(first, {
            xPercent: -5,
            yPercent: -20,
            rotation: -2,
            duration: .62,
            ease: 'none'
          }, 0);

          timeline.to(second, {
            xPercent: 12,
            yPercent: -8,
            rotation: 2,
            duration: .72,
            ease: 'none'
          }, 0);
        }

        const orbit = stage.querySelector<HTMLElement>(
          '.aero-orbit'
        );

        const light = stage.querySelectorAll('.aero-orbit-light');
        if (light.length) timeline.to(light, { opacity: 0, duration: .65, ease: 'none' }, .05);

        if (horizon) {
          timeline.to(horizon, {
            opacity: .38,
            duration: 1,
            ease: 'none'
          }, 0);
        }

        const trigger = ScrollTrigger.create({
          id: 'aero-discovery-narrative',
          trigger: stage,
          start: 'top top',

          end: () => '+=' + Math.max(
            1,
            stage.offsetHeight - window.innerHeight,
            hero.offsetHeight * .75
          ),

          animation: timeline,
          scrub: true,
          invalidateOnRefresh: true,

          onUpdate: state => publish(state.progress),
          onRefresh: state => publish(state.progress)
        });

        publish(trigger.progress);

        if (orbit) {
          gsap.to(orbit, {
            opacity: 0,
            ease: 'none',
            scrollTrigger: {
              id: 'aero-discovery-exit',
              trigger: stage,
              start: 'bottom 90%',
              end: 'bottom 35%',
              scrub: true,
              invalidateOnRefresh: true
            }
          });
        }

        const chapters = root.querySelectorAll<HTMLElement>('.aero-journey-planner, .aero-journey-inner > h2');
        for (const chapter of chapters) {
          const words: HTMLElement[] = chapter.matches('[data-aero-chapter-reveal]')
            ? [chapter] : Array.from(chapter.querySelectorAll<HTMLElement>('[data-aero-chapter-reveal]'));
          if (!words.length) continue;
          gsap.fromTo(words, { y: 17, opacity: .68 }, {
            y: 0, opacity: 1, stagger: .07, ease: 'power2.out',
            scrollTrigger: {
              trigger: chapter,
              start: 'top 94%',
              end: 'top 68%',
              scrub: true
            }
          });
        }

        return () => {
          if (comet) {
            comet.setAttribute('cx', '625');
            comet.setAttribute('cy', '109');
          }
          publish(0);
        };
      }
    );

    // Discovery uses one damped playhead; pointer motion keeps ownership of frame transforms.
    media.add(
      '(min-width: 901px) and (prefers-reduced-motion: no-preference) and (forced-colors: none)',
      () => {
        const section = stage.querySelector<HTMLElement>('.aero-editorial');
        const gallery = section?.querySelector<HTMLElement>('[data-orbital-gallery]');
        const handoff = gallery?.querySelector<HTMLElement>('[data-aero-gallery-handoff]');
        const words = gallery?.querySelectorAll<HTMLElement>('[data-aero-discovery-word]');
        const frames = gallery?.querySelectorAll<HTMLElement>('[data-orbit-frame]');
        const label = gallery?.querySelector<HTMLElement>('.aero-desktop-chapter');
        if (!section || !gallery || !handoff || !words?.length || !frames?.length) return;

        // Translate the approved viewport thresholds into normalized timeline positions.
        const total = .86;
        const galleryStart = .08 / total;
        const galleryDuration = .78 / total;
        const wordDuration = .57 / total;
        const smooth = (p: number): number => p * p * (3 - 2 * p);
        const arrival = gsap.timeline({
          scrollTrigger: {
            id: 'aero-discovery-immersion',
            trigger: section,
            start: 'top 92%',
            end: 'top 6%',
            scrub: .45,
            invalidateOnRefresh: true
          }
        });

        arrival.fromTo(marker, { '--aero-discovery-earth-presence': 1 }, {
          '--aero-discovery-earth-presence': 0, duration: .48 / total, ease: smooth
        }, .16 / total);

        arrival.fromTo(section, { '--aero-discovery-atmosphere': 0 }, {
          '--aero-discovery-atmosphere': 1, duration: galleryDuration / 1.4, ease: smooth
        }, galleryStart);

        if (label) {
          arrival.fromTo(label, { opacity: .45 }, {
            opacity: 1, duration: wordDuration / 2, ease: smooth
          }, 0);
        }

        words.forEach((word, index) => {
          const delay = Math.min(index * .06, .6);
          arrival.fromTo(word, { y: 30, z: -90, rotationX: 12, opacity: .2 }, {
            y: 0, z: 0, rotationX: 0, opacity: 1,
            duration: wordDuration * (1 - delay), ease: smooth
          }, wordDuration * delay);
        });

        arrival.fromTo(handoff, { y: 48, scale: .93, opacity: .25 }, {
          y: 0, scale: 1, opacity: 1, duration: galleryDuration, ease: smooth
        }, galleryStart);

        frames.forEach((frame, index) => {
          const delay = [0, .12, .19][index] ?? .15;
          arrival.fromTo(frame, {
            '--aero-discovery-rise': index === 0 ? '24px' : '55px',
            '--aero-discovery-scale': index === 0 ? .86 : .74
          }, {
            '--aero-discovery-rise': '0px',
            '--aero-discovery-scale': 1,
            duration: galleryDuration * (1 - delay), ease: smooth
          }, galleryStart + galleryDuration * delay);
        });
      }
    );

    // Retain lightweight narrow-screen scroll response.
    media.add(
      '(max-width: 780px) and (prefers-reduced-motion: no-preference)',
      () => {
        const trigger = ScrollTrigger.create({
          trigger: hero,
          start: 'top top',
          end: 'bottom top',
          onUpdate: state => publish(state.progress),
          onRefresh: state => publish(state.progress)
        });

        publish(trigger.progress);

        return () => publish(0);
      }
    );

    return () => media.revert();
  });

  return null;
}
