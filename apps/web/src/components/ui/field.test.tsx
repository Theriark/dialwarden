// @vitest-environment jsdom
// Re-walk F5 and the Test Engineer on PR 69: every field gives Chrome an id
// or name and an autocomplete, so the console stays free of form hints.
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { SelectField, TextAreaField, TextField } from "./field";

afterEach(cleanup);

describe("fields", () => {
  it("names a select and asks the browser for nothing", () => {
    render(
      <SelectField
        id="choice"
        label="Choice"
        value="a"
        options={[{ value: "a", label: "A" }]}
        onChange={() => undefined}
      />,
    );
    const select = screen.getByLabelText("Choice");
    expect(select.getAttribute("name")).toBe("choice");
    expect(select.getAttribute("autocomplete")).toBe("off");
  });

  it("turns autocomplete off unless a field asks for its own", () => {
    render(
      <>
        <TextField id="plain" label="Plain" />
        <TextField id="mail" label="Mail" autoComplete="email" />
        <TextAreaField id="notes" label="Notes" />
      </>,
    );
    expect(screen.getByLabelText("Plain").getAttribute("autocomplete")).toBe(
      "off",
    );
    expect(screen.getByLabelText("Mail").getAttribute("autocomplete")).toBe(
      "email",
    );
    expect(screen.getByLabelText("Notes").getAttribute("autocomplete")).toBe(
      "off",
    );
  });
});
