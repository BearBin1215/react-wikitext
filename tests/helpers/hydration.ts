import { act } from "@testing-library/react";
import type { ReactNode } from "react";
import { hydrateRoot } from "react-dom/client";
import { expect } from "vitest";

export async function expectStableHydration(
  container: HTMLElement,
  view: ReactNode,
  selector: string,
): Promise<void> {
  const serverNodes = Array.from(container.querySelectorAll(selector));
  expect(serverNodes.length).toBeGreaterThan(0);
  const errors: unknown[] = [];
  let root: ReturnType<typeof hydrateRoot> | undefined;
  try {
    await act(async () => {
      root = hydrateRoot(container, view, { onRecoverableError: (error) => errors.push(error) });
    });
    expect(errors).toEqual([]);
    const clientNodes = Array.from(container.querySelectorAll(selector));
    expect(clientNodes).toHaveLength(serverNodes.length);
    clientNodes.forEach((node, index) => expect(node).toBe(serverNodes[index]));
  } finally {
    if (root) {
      await act(async () => root?.unmount());
    }
  }
}
