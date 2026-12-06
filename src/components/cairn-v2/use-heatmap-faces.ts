"use client";

import { useEffect, type RefObject } from "react";
import { useReducedEffects } from "./use-home-theme";

/** V28 spring geometry lives on the decorative face, never the hit area. */
export function useHeatmapFaces(matrix: RefObject<HTMLDivElement | null>, layoutKey: string) {
  const [reduceEffects] = useReducedEffects();
  useEffect(() => {
    const root = matrix.current;
    if (!root || reduceEffects) return;
    const reduced = matchMedia("(prefers-reduced-motion: reduce)");
    const mouse = matchMedia("(hover:hover) and (pointer:fine)");
    const forced = matchMedia("(forced-colors: active)");
    const cells = [...root.querySelectorAll<HTMLButtonElement>("[data-heat-face]")].map(button => {
      const [row, col] = button.dataset.heatFace!.split(":").map(Number);
      return { button, row, col, position: 0, velocity: 0, grow: 0, bounds: "" };
    });
    if (!cells.length) return;
    const byPosition = new Map(cells.map(cell => [cell.row + ":" + cell.col, cell]));
    const byButton = new Map(cells.map(cell => [cell.button, cell]));
    type Cell = typeof cells[number];
    let target: Cell | undefined, hover: Cell | undefined, focus: Cell | undefined, pulse: Cell | undefined;
    let frame = 0, lastTime = 0, leaveTimer = 0, pulseTimer = 0, growth = 0;
    const allowed = () => !reduced.matches && !forced.matches && !document.hidden;
    function mark(next: Cell | undefined) {
      if (next === target) return;
      if (target) delete target.button.dataset.heatElastic;
      target = next;
      if (target) target.button.dataset.heatElastic = "true";
    }
    function draw() {
      const budget = Math.max(1, cells.reduce((sum, cell) => sum + Math.max(0, cell.position), 0));
      for (const cell of cells) cell.grow = growth * Math.max(0, cell.position) / budget;
      const neighbor = (row: number, col: number) => byPosition.get(row + ":" + col)?.grow ?? 0;
      for (const cell of cells) {
        const { row, col, grow } = cell;
        const contacts = [neighbor(row - 1, col), neighbor(row, col + 1), neighbor(row + 1, col), neighbor(row, col - 1)];
        const inset = contacts.map(amount => ((cell !== target && amount > .001 ? amount : -grow).toFixed(2)) + "px").join(" ");
        if (inset !== cell.bounds) {
          cell.button.style.setProperty("--heat-face-inset", inset);
          cell.bounds = inset;
        }
      }
    }
    function reset() {
      cancelAnimationFrame(frame);
      clearTimeout(leaveTimer);
      clearTimeout(pulseTimer);
      frame = lastTime = 0;
      hover = focus = pulse = undefined;
      mark(undefined);
      for (const cell of cells) {
        cell.position = cell.velocity = 0;
      }
      draw();
    }
    function measure() {
      reset();
      growth = Math.min(7, ...cells.map(({ button }) => Math.min(button.offsetWidth, button.offsetHeight) * .16));
    }
    function tick(time: number) {
      frame = 0;
      if (!allowed()) return reset();
      const elapsed = Math.min(32, lastTime ? time - lastTime : 16);
      lastTime = time;
      const steps = Math.max(1, Math.ceil(elapsed / 8)), dt = elapsed / steps / 1000;
      let moving = false;
      for (const cell of cells) {
        const goal = cell === target ? 1 : 0;
        for (let step = 0; step < steps; step++) {
          cell.velocity += (360 * (goal - cell.position) - 27 * cell.velocity) * dt;
          cell.position += cell.velocity * dt;
        }
        if (Math.abs(goal - cell.position) < .001 && Math.abs(cell.velocity) < .015) {
          cell.position = goal;
          cell.velocity = 0;
        } else moving = true;
      }
      draw();
      if (moving) frame = requestAnimationFrame(tick);
      else lastTime = 0;
    }
    function update() {
      if (!allowed()) return reset();
      mark(hover ?? focus ?? pulse);
      if (!frame) frame = requestAnimationFrame(tick);
    }
    const face = (event: Event) => event.target instanceof Element
      ? byButton.get(event.target.closest<HTMLButtonElement>("[data-heat-face]")!) : undefined;
    const pointer = (event: PointerEvent) => {
      if (event.pointerType !== "mouse" || !mouse.matches) return;
      const cell = face(event);
      if (!cell) return;
      clearTimeout(leaveTimer);
      if (hover === cell && !focus) return;
      hover = cell;
      focus = pulse = undefined;
      update();
    };
    const out = (event: PointerEvent) => {
      if (event.pointerType !== "mouse") return;
      clearTimeout(leaveTimer);
      leaveTimer = window.setTimeout(leave, 42);
    };
    const leave = () => {
      clearTimeout(leaveTimer);
      hover = undefined;
      update();
    };
    const focusIn = (event: FocusEvent) => {
      const cell = face(event);
      if (!cell?.button.matches(":focus-visible")) return;
      hover = pulse = undefined;
      focus = cell;
      update();
    };
    const focusOut = () => { focus = undefined; update(); };
    const click = (event: MouseEvent) => {
      const cell = face(event);
      if (!cell || cell === hover || cell === focus || !allowed()) return;
      pulse = cell;
      clearTimeout(pulseTimer);
      update();
      pulseTimer = window.setTimeout(() => { pulse = undefined; update(); }, 320);
    };
    const scroll = () => { if (frame || target) reset(); };
    const resize = new ResizeObserver(measure);
    resize.observe(root);
    root.addEventListener("pointerover", pointer);
    root.addEventListener("pointermove", pointer);
    root.addEventListener("pointerout", out);
    root.addEventListener("pointerleave", leave);
    root.addEventListener("pointercancel", reset);
    root.addEventListener("focusin", focusIn);
    root.addEventListener("focusout", focusOut);
    root.addEventListener("click", click);
    document.addEventListener("scroll", scroll, true);
    document.addEventListener("visibilitychange", reset);
    for (const media of [reduced, mouse, forced]) media.addEventListener("change", reset);
    measure();
    return () => {
      resize.disconnect();
      root.removeEventListener("pointerover", pointer);
      root.removeEventListener("pointermove", pointer);
      root.removeEventListener("pointerout", out);
      root.removeEventListener("pointerleave", leave);
      root.removeEventListener("pointercancel", reset);
      root.removeEventListener("focusin", focusIn);
      root.removeEventListener("focusout", focusOut);
      root.removeEventListener("click", click);
      document.removeEventListener("scroll", scroll, true);
      document.removeEventListener("visibilitychange", reset);
      for (const media of [reduced, mouse, forced]) media.removeEventListener("change", reset);
      reset();
      cells.forEach(({ button }) => button.style.removeProperty("--heat-face-inset"));
    };
  }, [matrix, layoutKey, reduceEffects]);
}
