// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { Dialog } from "../src/components/Dialog";

// jsdom has no <dialog> methods.
beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
});
afterEach(cleanup);

describe("Dialog cancel", () => {
  test("Escape (the dialog's own cancel) closes it", () => {
    const onOpenChange = vi.fn();
    render(
      <Dialog open onOpenChange={onOpenChange} title="Catat biaya">
        <input type="file" aria-label="File" />
      </Dialog>,
    );
    fireEvent(screen.getByRole("dialog"), new Event("cancel", { cancelable: true }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  // A file input fires a bubbling "cancel" when its picker is dismissed without a choice.
  test("a child's bubbling cancel (a dismissed file picker) leaves it open", () => {
    const onOpenChange = vi.fn();
    render(
      <Dialog open onOpenChange={onOpenChange} title="Catat biaya">
        <input type="file" aria-label="File" />
      </Dialog>,
    );
    fireEvent(screen.getByLabelText("File"), new Event("cancel", { bubbles: true, cancelable: true }));
    expect(onOpenChange).not.toHaveBeenCalled();
  });
});

describe("Dialog native close", () => {
  test("while loading, a dialog the browser closed anyway is shown again", () => {
    const onOpenChange = vi.fn();
    render(<Dialog open loading onOpenChange={onOpenChange} title="Catat biaya" />);
    const dialog = screen.getByRole("dialog") as HTMLDialogElement;
    dialog.close();
    fireEvent(dialog, new Event("close"));
    expect(dialog.open).toBe(true);
    expect(onOpenChange).not.toHaveBeenCalled();
  });

  test("when not loading, a native close reaches onOpenChange", () => {
    const onOpenChange = vi.fn();
    render(<Dialog open onOpenChange={onOpenChange} title="Catat biaya" />);
    fireEvent(screen.getByRole("dialog"), new Event("close"));
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
});
