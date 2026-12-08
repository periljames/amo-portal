import { useEffect, useRef, useState, type RefObject } from "react";

export type PdfZoomAnchor = { top: number; left: number; x: number; y: number; ratio: number };

/** Preview zoom on the compositor, then rasterise once after the gesture. */
export function usePdfGestures(
  viewport: RefObject<HTMLDivElement | null>,
  percent: number,
  commit: (percent: number, anchor: PdfZoomAnchor) => void,
) {
  const [touchInput, setTouchInput] = useState(() => navigator.maxTouchPoints > 0 || matchMedia("(pointer: coarse)").matches);
  const current = useRef({ percent, commit });
  current.current = { percent, commit };
  useEffect(() => {
    const element = viewport.current;
    if (!element) return;
    let gesture: { start: number; next: number; distance: number; anchor: PdfZoomAnchor } | null = null;
    let timer: number | undefined;
    let frame: number | null = null;
    const canvas = () => element.querySelector<HTMLElement>(".pdfv3-virtual-canvas");
    const begin = (x: number, y: number, distance = 1) => {
      const bounds = element.getBoundingClientRect();
      gesture = { start: current.current.percent, next: current.current.percent, distance,
        anchor: { top: element.scrollTop, left: element.scrollLeft, x: x - bounds.left, y: y - bounds.top, ratio: 1 } };
      element.classList.add("is-zooming");
    };
    const preview = (value: number) => {
      if (!gesture) return;
      gesture.next = Math.min(400, Math.max(50, value));
      gesture.anchor.ratio = gesture.next / gesture.start;
      if (frame !== null) return;
      frame = window.requestAnimationFrame(() => {
        frame = null;
        if (!gesture) return;
        const surface = canvas();
        if (surface) {
          surface.style.transformOrigin = `${gesture.anchor.left + gesture.anchor.x}px ${gesture.anchor.top + gesture.anchor.y}px`;
          surface.style.transform = `scale(${gesture.anchor.ratio})`;
          surface.style.willChange = "transform";
        }
      });
    };
    const finish = () => {
      if (!gesture) return;
      const completed = gesture; gesture = null;
      if (frame !== null) { window.cancelAnimationFrame(frame); frame = null; }
      const surface = canvas();
      if (surface) { surface.style.transform = ""; surface.style.transformOrigin = ""; surface.style.willChange = ""; }
      element.classList.remove("is-zooming");
      if (Math.abs(completed.next - completed.start) >= 1) current.current.commit(Math.round(completed.next), completed.anchor);
    };
    const touchStart = (event: TouchEvent) => {
      setTouchInput(true);
      if (event.touches.length !== 2) return;
      if (event.cancelable) event.preventDefault();
      const [a, b] = Array.from(event.touches);
      begin((a.clientX + b.clientX) / 2, (a.clientY + b.clientY) / 2, Math.max(1, Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY)));
    };
    const touchMove = (event: TouchEvent) => {
      if (!gesture || event.touches.length !== 2) return;
      if (event.cancelable) event.preventDefault();
      const [a, b] = Array.from(event.touches);
      preview(gesture.start * Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY) / gesture.distance);
    };
    const touchEnd = (event: TouchEvent) => { if (event.touches.length < 2) finish(); };
    const wheel = (event: WheelEvent) => {
      if (!event.ctrlKey) return;
      event.preventDefault();
      if (!gesture) begin(event.clientX, event.clientY);
      preview(gesture!.next * Math.exp(-Math.max(-100, Math.min(100, event.deltaY)) * 0.008));
      window.clearTimeout(timer); timer = window.setTimeout(finish, 140);
    };
    const pointer = (event: PointerEvent) => setTouchInput(event.pointerType === "touch" || event.pointerType === "pen");
    element.addEventListener("touchstart", touchStart, { passive: false });
    element.addEventListener("touchmove", touchMove, { passive: false });
    element.addEventListener("touchend", touchEnd);
    element.addEventListener("touchcancel", touchEnd);
    element.addEventListener("wheel", wheel, { passive: false });
    element.addEventListener("pointerdown", pointer);
    return () => {
      window.clearTimeout(timer);
      if (frame !== null) window.cancelAnimationFrame(frame);
      element.removeEventListener("touchstart", touchStart); element.removeEventListener("touchmove", touchMove);
      element.removeEventListener("touchend", touchEnd); element.removeEventListener("touchcancel", touchEnd);
      element.removeEventListener("wheel", wheel); element.removeEventListener("pointerdown", pointer);
      const surface = canvas(); if (surface) surface.style.transform = "";
    };
  }, [viewport]);
  return touchInput;
}
