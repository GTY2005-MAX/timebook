import { useEffect, useRef } from 'react';
import type { CSSProperties } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';

export const SWIPE_ROUTES = ['/', '/plans', '/summary', '/actual'] as const;

interface Gesture {
  id: number;
  x: number;
  y: number;
  time: number;
  axis: 'pending' | 'horizontal';
  offset: number;
}

export function useSwipePages(
  beforeNavigate?: (path: (typeof SWIPE_ROUTES)[number]) => boolean,
) {
  const location = useLocation();
  const navigate = useNavigate();
  const pageRef = useRef<HTMLElement>(null);
  const trackRef = useRef<HTMLDivElement>(null);
  const gesture = useRef<Gesture | null>(null);
  const index = SWIPE_ROUTES.indexOf(location.pathname as (typeof SWIPE_ROUTES)[number]);
  const activeIndex = index < 0 ? 0 : index;

  useEffect(() => {
    if (index < 0) {
      navigate(location.pathname === '/records' ? '/summary' : '/', { replace: true });
    }
  }, [index, location.pathname, navigate]);

  useEffect(() => {
    const page = pageRef.current;
    const track = trackRef.current;
    if (!page || !track || index < 0) return;
    const base = () => `translate3d(-${activeIndex * 100}%,0,0)`;
    const reset = () => {
      gesture.current = null;
      track.classList.remove('is-dragging');
      track.style.transform = base();
    };
    const down = (event: PointerEvent) => {
      if (gesture.current?.axis === 'horizontal') reset();
      gesture.current = null;
      if (
        event.pointerType !== 'touch' || !event.isPrimary ||
        (event.target instanceof Element && event.target.closest('[data-swipe-ignore]'))
      ) return;
      gesture.current = {
        id: event.pointerId, x: event.clientX, y: event.clientY,
        time: performance.now(), axis: 'pending', offset: 0,
      };
    };
    const move = (event: PointerEvent) => {
      const state = gesture.current;
      if (!state || state.id !== event.pointerId) return;
      const dx = event.clientX - state.x;
      const dy = event.clientY - state.y;
      if (state.axis === 'pending') {
        if (Math.max(Math.abs(dx), Math.abs(dy)) < 6) return;
        if (Math.abs(dx) <= Math.abs(dy) * 1.15) {
          gesture.current = null;
          return;
        }
        state.axis = 'horizontal';
        track.classList.add('is-dragging');
      }
      if (event.cancelable) event.preventDefault();
      const width = page.clientWidth || innerWidth;
      const hasTarget =
        dx < 0 ? activeIndex < SWIPE_ROUTES.length - 1 : activeIndex > 0;
      state.offset = Math.max(-width, Math.min(width,
        hasTarget ? dx : Math.sign(dx) * Math.min(Math.abs(dx) * 0.22, 36)));
      track.style.transform = `translate3d(calc(-${activeIndex * 100}% ${
        state.offset >= 0 ? '+' : '-'} ${Math.abs(state.offset)}px),0,0)`;
    };
    const up = (event: PointerEvent) => {
      const state = gesture.current;
      gesture.current = null;
      if (!state || state.id !== event.pointerId) return;
      if (state.axis !== 'horizontal') return track.classList.remove('is-dragging');
      const width = page.clientWidth || innerWidth;
      const distance = Math.abs(state.offset);
      const speed = distance / Math.max(1, performance.now() - state.time);
      const next = activeIndex + (state.offset < 0 ? 1 : -1);
      const shouldTurn =
        next >= 0 && next < SWIPE_ROUTES.length && state.offset !== 0 &&
        (distance >= Math.min(72, Math.max(40, width * 0.15)) ||
          (distance >= 18 && speed >= 0.25));
      const suppress = (click: MouseEvent) => {
        click.preventDefault();
        click.stopPropagation();
      };
      page.addEventListener('click', suppress, { capture: true, once: true });
      setTimeout(() => page.removeEventListener('click', suppress, { capture: true }), 80);
      track.classList.remove('is-dragging');
      if (!shouldTurn) return reset();
      const path = SWIPE_ROUTES[next];
      if (beforeNavigate && !beforeNavigate(path)) reset();
      else navigate(path);
    };
    page.addEventListener('pointerdown', down);
    page.addEventListener('pointermove', move, { passive: false });
    page.addEventListener('pointerup', up);
    page.addEventListener('pointercancel', reset);
    return () => {
      gesture.current = null;
      track.classList.remove('is-dragging');
      page.removeEventListener('pointerdown', down);
      page.removeEventListener('pointermove', move);
      page.removeEventListener('pointerup', up);
      page.removeEventListener('pointercancel', reset);
    };
  }, [activeIndex, beforeNavigate, index, navigate]);

  const trackStyle: CSSProperties = {
    transform: `translate3d(-${activeIndex * 100}%,0,0)`,
  };
  return { activeIndex, pageRef, trackRef, trackStyle };
}
