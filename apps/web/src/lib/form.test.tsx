// @vitest-environment jsdom
// The form helpers (PR 67, Test Engineer L1 on ed06b5d): holdSubmit keeps a
// grouping form from submitting natively (a GET carrying every field,
// secrets included), and submitOnEnter submits only from an input and never
// mid-composition.
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { FormEvent } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { holdSubmit, submitOnEnter } from "./form";

afterEach(cleanup);

describe("holdSubmit", () => {
  it("prevents the native submit", () => {
    const event = { preventDefault: vi.fn() };
    holdSubmit(event as unknown as FormEvent<HTMLFormElement>);
    expect(event.preventDefault).toHaveBeenCalledOnce();
  });
});

describe("submitOnEnter", () => {
  function renderForm() {
    const submitted = vi.fn();
    const clicked = vi.fn();
    render(
      <form
        onKeyDown={submitOnEnter}
        onSubmit={(event) => {
          event.preventDefault();
          submitted();
        }}
      >
        <input aria-label="Name" />
        <button type="button" onClick={clicked}>
          Toggle
        </button>
      </form>,
    );
    return { submitted, clicked };
  }

  it("submits on Enter in an input", () => {
    const { submitted } = renderForm();
    const going = fireEvent.keyDown(screen.getByLabelText("Name"), {
      key: "Enter",
    });
    expect(going).toBe(false);
    expect(submitted).toHaveBeenCalledOnce();
  });

  it("leaves Enter on a button to the button", () => {
    const { submitted } = renderForm();
    const going = fireEvent.keyDown(
      screen.getByRole("button", { name: "Toggle" }),
      { key: "Enter" },
    );
    expect(going).toBe(true);
    expect(submitted).not.toHaveBeenCalled();
  });

  it("does nothing while an input method is composing", () => {
    const { submitted } = renderForm();
    const going = fireEvent.keyDown(screen.getByLabelText("Name"), {
      key: "Enter",
      isComposing: true,
    });
    expect(going).toBe(true);
    expect(submitted).not.toHaveBeenCalled();
  });

  it("ignores other keys", () => {
    const { submitted } = renderForm();
    fireEvent.keyDown(screen.getByLabelText("Name"), { key: "a" });
    expect(submitted).not.toHaveBeenCalled();
  });
});
