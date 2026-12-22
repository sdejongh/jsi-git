import { createContext, type ReactNode, useContext } from "react";
import { create } from "zustand";

interface OpenOverlay {
  id: number;
  content: ReactNode;
  resolve: (value: unknown) => void;
}

const useOverlays = create<{ items: OpenOverlay[] }>(() => ({ items: [] }));
let nextId = 1;

interface OverlayHandle<R> {
  open: boolean;
  /** Closes the dialog and settles the promise returned by openDialog. */
  close: (result?: R) => void;
}

const OverlayContext = createContext<OverlayHandle<unknown> | null>(null);

/**
 * Opens a dialog from anywhere, including outside React, and resolves when it closes.
 * The dialog reads its handle with `useDialogHandle()`:
 *
 *   const name = await openDialog<string>(<RenameBranchDialog branch={branch} />);
 */
export function openDialog<R = void>(content: ReactNode): Promise<R | undefined> {
  return new Promise((resolve) => {
    const id = nextId++;
    useOverlays.setState((state) => ({
      items: [...state.items, { id, content, resolve: resolve as (value: unknown) => void }],
    }));
  });
}

function closeOverlay(id: number, result: unknown) {
  const item = useOverlays.getState().items.find((overlay) => overlay.id === id);
  useOverlays.setState((state) => ({ items: state.items.filter((overlay) => overlay.id !== id) }));
  item?.resolve(result);
}

/** Closes them all without an answer. For tests: they outlive what opened them. */
export function closeDialogs(): void {
  for (const { id } of useOverlays.getState().items) closeOverlay(id, undefined);
}

/** For the content of `openDialog`. */
export function useDialogHandle<R = void>(): OverlayHandle<R> {
  const handle = useContext(OverlayContext);
  if (!handle) throw new Error("useDialogHandle must be used in a dialog opened with openDialog()");
  return handle as OverlayHandle<R>;
}

/** Whether no other dialog waits below this one. */
export const useIsOnlyDialog = () => useOverlays((state) => state.items.length < 2);

/** Rendered once by the shell. */
export function OverlayHost() {
  const items = useOverlays((state) => state.items);
  return items.map((item) => (
    <OverlayContext.Provider
      key={item.id}
      value={{ open: true, close: (result) => closeOverlay(item.id, result) }}
    >
      {item.content}
    </OverlayContext.Provider>
  ));
}
