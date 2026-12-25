import { useEffect, useRef } from 'react';
import type { CSSProperties } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';

export const SWIPE_ROUTES = [
  '/',
  '/plans',
  '/records',
  '/summary',
] as const;

const IGNORE_SELECTOR = '[data-swipe-ignore]';
const AXIS_LOCK_DISTANCE = 6;

interface SwipeGesture {
  pointerId: number;
  startX: number;
  startY: number;
  startedAt: number;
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
  const gestureRef = useRef<SwipeGesture | null>(null);
  const routeIndex = SWIPE_ROUTES.indexOf(
    location.pathname as (typeof SWIPE_ROUTES)[number],
  );
  const activeIndex = routeIndex >= 0 ? routeIndex : 0;

  useEffect(() => {
    if (routeIndex === -1) {
      navigate('/', { replace: true });
    }
  }, [navigate, routeIndex]);

  useEffect(() => {
    const page = pageRef.current;
    const track = trackRef.current;
    if (!page || !track || routeIndex === -1) return;
    const pageElement = page;
    const trackElement = track;

    function baseTransform(): string {
      return `translate3d(-${activeIndex * 100}%, 0, 0)`;
    }

    function resetPosition() {
      gestureRef.current = null;
      trackElement.classList.remove('is-dragging');
      trackElement.style.transform = baseTransform();
    }

    function handlePointerDown(event: PointerEvent) {
      if (gestureRef.current?.axis === 'horizontal') {
        resetPosition();
      }
      gestureRef.current = null;

      if (event.pointerType !== 'touch' || !event.isPrimary) return;

      const target = event.target;
      if (target instanceof Element && target.closest(IGNORE_SELECTOR)) {
        return;
      }

      gestureRef.current = {
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        startedAt: performance.now(),
        axis: 'pending',
        offset: 0,
      };
    }

    function handlePointerMove(event: PointerEvent) {
      const gesture = gestureRef.current;
      if (!gesture || gesture.pointerId !== event.pointerId) return;

      const deltaX = event.clientX - gesture.startX;
      const deltaY = event.clientY - gesture.startY;

      if (gesture.axis === 'pending') {
        const horizontalDistance = Math.abs(deltaX);
        const verticalDistance = Math.abs(deltaY);
        if (Math.max(horizontalDistance, verticalDistance) < AXIS_LOCK_DISTANCE) {
          return;
        }

        if (horizontalDistance <= verticalDistance * 1.15) {
          gestureRef.current = null;
          return;
        }

        gesture.axis = 'horizontal';
        trackElement.classList.add('is-dragging');
      }

      if (event.cancelable) {
        event.preventDefault();
      }

      const width = pageElement.clientWidth || window.innerWidth;
      let offset = deltaX;
      const hasTarget =
        deltaX < 0
          ? activeIndex < SWIPE_ROUTES.length - 1
          : activeIndex > 0;

      if (!hasTarget) {
        offset = Math.sign(deltaX) * Math.min(Math.abs(deltaX) * 0.22, 36);
      }

      offset = Math.max(-width, Math.min(width, offset));
      gesture.offset = offset;
      const offsetExpression =
        offset >= 0 ? `+ ${offset}px` : `- ${Math.abs(offset)}px`;
      trackElement.style.transform = `translate3d(calc(-${activeIndex * 100}% ${offsetExpression}), 0, 0)`;
    }

    function handlePointerUp(event: PointerEvent) {
      const gesture = gestureRef.current;
      gestureRef.current = null;
      if (!gesture || gesture.pointerId !== event.pointerId) return;

      if (gesture.axis !== 'horizontal') {
        trackElement.classList.remove('is-dragging');
        return;
      }

      const width = pageElement.clientWidth || window.innerWidth;
      const distance = Math.abs(gesture.offset);
      const elapsed = Math.max(1, performance.now() - gesture.startedAt);
      const velocity = distance / elapsed;
      const threshold = Math.min(72, Math.max(40, width * 0.15));
      const nextIndex = activeIndex + (gesture.offset < 0 ? 1 : -1);
      const hasTarget = nextIndex >= 0 && nextIndex < SWIPE_ROUTES.length;
      const shouldSwitch =
        hasTarget &&
        gesture.offset !== 0 &&
        (distance >= threshold || (distance >= 18 && velocity >= 0.25));

      const suppressClick = (clickEvent: MouseEvent) => {
        clickEvent.preventDefault();
        clickEvent.stopPropagation();
      };
      pageElement.addEventListener('click', suppressClick, {
        capture: true,
        once: true,
      });
      window.setTimeout(() => {
        pageElement.removeEventListener('click', suppressClick, {
          capture: true,
        });
      }, 80);
      trackElement.classList.remove('is-dragging');
      if (shouldSwitch) {
        const nextRoute = SWIPE_ROUTES[nextIndex];
        if (beforeNavigate && !beforeNavigate(nextRoute)) {
          resetPosition();
        } else {
          navigate(nextRoute);
        }
      } else {
        resetPosition();
      }
    }

    function handlePointerCancel() {
      resetPosition();
    }

    page.addEventListener('pointerdown', handlePointerDown);
    page.addEventListener('pointermove', handlePointerMove, { passive: false });
    page.addEventListener('pointerup', handlePointerUp);
    page.addEventListener('pointercancel', handlePointerCancel);

    return () => {
      gestureRef.current = null;
      trackElement.classList.remove('is-dragging');
      page.removeEventListener('pointerdown', handlePointerDown);
      page.removeEventListener('pointermove', handlePointerMove);
      page.removeEventListener('pointerup', handlePointerUp);
      page.removeEventListener('pointercancel', handlePointerCancel);
    };
  }, [activeIndex, beforeNavigate, navigate, routeIndex]);

  const trackStyle: CSSProperties = {
    transform: `translate3d(-${activeIndex * 100}%, 0, 0)`,
  };

  return { activeIndex, pageRef, trackRef, trackStyle };
}
