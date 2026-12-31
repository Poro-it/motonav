'use client';

import { useEffect, useRef } from 'react';

// A sheet or dialog laid over the app closes with the phone's Back button and with Escape,
// the way riders expect, in place of Back leaving the app with the sheet still open.
// Each open layer puts one entry into the browser's history; Back takes the top layer off.
// While a layer is open, Tab stays inside it, and when it closes the focus goes back
// to the control that opened it.
type Layer = { close: () => void; el: () => HTMLElement | null };
const stack: Layer[] = [];
let skip = 0; // Back steps we made ourselves, to take our own entry out again
let bound = false;

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
const focusables = (el: HTMLElement) => Array.from(el.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((x) => x.offsetParent !== null || x === document.activeElement);

function bind() {
  if (bound) return;
  bound = true;
  window.addEventListener('popstate', () => {
    if (skip > 0) {
      skip--;
      return;
    }
    stack.pop()?.close();
  });
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && stack.length && !e.defaultPrevented) history.back();
    if (e.key !== 'Tab' || !stack.length) return;
    const el = stack[stack.length - 1].el();
    if (!el) return;
    const list = focusables(el);
    if (!list.length) {
      e.preventDefault();
      el.focus();
      return;
    }
    const first = list[0];
    const last = list[list.length - 1];
    const at = document.activeElement as HTMLElement | null;
    if (!at || !el.contains(at)) {
      e.preventDefault();
      (e.shiftKey ? last : first).focus();
    } else if (e.shiftKey && at === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && at === last) {
      e.preventDefault();
      first.focus();
    }
  });
}

// Put the returned ref on the layer's outer element to get the focus handling.
export function useLayer<T extends HTMLElement = HTMLDivElement>(open: boolean, close: () => void) {
  const latest = useRef(close);
  latest.current = close;
  const ref = useRef<T>(null);
  useEffect(() => {
    if (!open) return;
    bind();
    const opener = document.activeElement as HTMLElement | null;
    const layer: Layer = { close: () => latest.current(), el: () => ref.current };
    stack.push(layer);
    history.pushState({ ...(history.state ?? {}), mnLayer: stack.length }, '');
    // move the focus in, unless a field inside already took it (autoFocus)
    const el = ref.current;
    if (el && !el.contains(document.activeElement)) {
      if (!el.hasAttribute('tabindex')) el.setAttribute('tabindex', '-1');
      el.focus({ preventScroll: true });
    }
    return () => {
      // back to the control that opened the layer, if it is still on screen
      if (opener && opener.isConnected && opener !== document.body) setTimeout(() => opener.focus({ preventScroll: true }), 0);
      // closed by its own button, not by Back: our entry is still in the history and comes out
      const i = stack.indexOf(layer);
      if (i < 0) return;
      stack.splice(i, 1);
      skip++;
      history.back();
    };
  }, [open]);
  return ref;
}
