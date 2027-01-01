import { useCallback, useEffect, useRef, useState } from 'react';
import type { AnimationSpeed } from '../../shared/types';
import { advanceRingPosition, resolveRingTarget } from '../utils/orbitLayout';

/** Time constant of the ease-out (ms); the ring visually settles after about 4x this. */
const EASE_MS: Record<AnimationSpeed, number> = { normal: 95, fast: 48, reduced: 0 };

interface RingState {
  /** Unbounded slot index that should rest at 6 o'clock. */
  target: number;
  /** Animated (fractional) slot index currently at 6 o'clock. */
  position: number;
  items: readonly unknown[];
  stepCount: number;
}

export interface UseOrbitRingOptions {
  items: readonly unknown[];
  selectedIndex: number;
  /** Running total of signed scroll steps; tells the ring which way to roll. */
  stepCount: number;
  ringSize: number;
  animationSpeed: AnimationSpeed;
}

/**
 * Maps the wrapped `selectedIndex` onto an endless ring and animates the ring's
 * position, so bubbles travel along the orbit instead of cutting across it.
 */
export function useOrbitRing({
  items,
  selectedIndex,
  stepCount,
  ringSize,
  animationSpeed,
}: UseOrbitRingOptions) {
  const [stored, setRing] = useState<RingState>(() => ({
    target: selectedIndex,
    position: selectedIndex,
    items,
    stepCount,
  }));

  let ring = stored;
  const target = resolveRingTarget(
    ring.target,
    stepCount - ring.stepCount,
    selectedIndex,
    items.length
  );
  if (target !== ring.target || items !== ring.items || stepCount !== ring.stepCount) {
    let position = ring.position;
    if (items !== ring.items) {
      // Different contents (navigation, filter, refresh): nothing to roll between.
      position = target;
    } else {
      // Long jumps roll at most half a turn.
      const maxTravel = ringSize / 2;
      position = Math.min(target + maxTravel, Math.max(target - maxTravel, position));
    }
    ring = { target, position, items, stepCount };
    setRing(ring);
  }

  const positionRef = useRef(ring.position);
  positionRef.current = ring.position;

  useEffect(() => {
    let position = positionRef.current;
    if (position === target) return;

    let last = performance.now();
    let frame = requestAnimationFrame(function tick(now) {
      position = advanceRingPosition(position, target, now - last, EASE_MS[animationSpeed]);
      last = Math.max(last, now);
      setRing((prev) => (prev.target === target ? { ...prev, position } : prev));
      if (position !== target) frame = requestAnimationFrame(tick);
    });
    return () => cancelAnimationFrame(frame);
  }, [target, animationSpeed]);

  /** Rolls a specific slot to 6 o'clock; the caller must select that slot's item too. */
  const rotateTo = useCallback((virtualIndex: number) => {
    setRing((prev) => ({ ...prev, target: virtualIndex }));
  }, []);

  return { position: ring.position, target, rotateTo };
}
