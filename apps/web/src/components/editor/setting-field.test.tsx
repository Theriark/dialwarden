// @vitest-environment jsdom
// The editor fields (screen 3) and the 400-setting performance smoke of
// dev-work-plan P5: the controls that fit each type, the badges, the inline
// validation, the secret masking, and the group accordion staying responsive.
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createElement, useCallback, useState } from "react";
import type { Setting } from "@dialwarden/packs-schema";
import { GroupSection } from "../../pages/server-settings";
import { FormScope } from "../ui/form-scope";
import { SettingField, unitHelp } from "./setting-field";

// Every text control the fields draw is counted, so the 400-setting test
// can tell how many fields one keystroke re-renders without a clock.
const textFieldRenders = vi.hoisted(() => ({ count: 0 }));
vi.mock("../ui/field", async (importOriginal) => {
  const original = await importOriginal<typeof import("../ui/field")>();
  return {
    ...original,
    TextField: (props: Parameters<typeof original.TextField>[0]) => {
      textFieldRenders.count += 1;
      return createElement(original.TextField, props);
    },
  };
});

afterEach(cleanup);

const LOCATOR = { kind: "ini", section: null, key: "k" } as const;

function setting(overrides: Partial<Setting> = {}): Setting {
  return {
    key: "expRate",
    label: "Exp rate",
    file: "settings",
    locator: LOCATOR,
    type: "float",
    description: "How fast the experience grows.",
    ...overrides,
  };
}

describe("SettingField", () => {
  it("renders a number field with the unit and the validation message", () => {
    render(
      <SettingField
        setting={setting({ unit: "×", min: 0, max: 5, step: 0.5 })}
        value={9}
        edited
        issue="Must be at most 5 ×."
        disabled={false}
        onChange={() => {
          /* not used here */
        }}
        onReset={() => {
          /* not used here */
        }}
      />,
    );
    const input = screen.getByLabelText("Exp rate") as HTMLInputElement;
    expect(input.type).toBe("number");
    expect(input.value).toBe("9");
    expect(screen.getByText(/Unit: ×\./)).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toContain(
      "Must be at most 5 ×.",
    );
  });

  // Test Engineer on PR 69: the unit line uses the range messages' words,
  // and drops a unit that only names what the number is.
  it("words the unit of a number setting as the range messages do", () => {
    const help = (unit: string | undefined) =>
      unitHelp(setting({ unit, description: "About it." } as never));
    expect(help("multiplier")).toBe("About it. Unit: multiplier (×).");
    expect(help("percent")).toBe("About it. Unit: percent (%).");
    expect(help("seconds")).toBe("About it. Unit: seconds.");
    expect(help("port")).toBe("About it.");
    expect(help("count")).toBe("About it.");
    expect(help(undefined)).toBe("About it.");
  });

  // phase-report-07 F-P7-2: a warning is told in the warning colour as a
  // status; the control stays valid. An error keeps the alert.
  it("renders a warning-severity issue as a status in the warning style", () => {
    render(
      <SettingField
        setting={setting({ removedIn: "3.0" })}
        value={2}
        edited={false}
        issue="Gone in 3.0: the game ignores it."
        severity="warning"
        disabled={false}
        onChange={() => {
          /* not used here */
        }}
        onReset={() => {
          /* not used here */
        }}
      />,
    );
    const note = screen.getByText("Gone in 3.0: the game ignores it.");
    expect(note.getAttribute("role")).toBe("status");
    expect(note.className).toContain("text-warning");
    expect(screen.queryByRole("alert")).toBeNull();
    const input = screen.getByLabelText("Exp rate") as HTMLInputElement;
    expect(input.getAttribute("aria-invalid")).toBeNull();
    expect(input.getAttribute("aria-describedby")).toBe(
      "setting-expRate-warning setting-expRate-help",
    );
  });

  // P10-B2 review L2: the masked list field (adminlist and the like) tells a
  // warning the same way as every other field, and keeps the alert for an
  // error.
  it("renders a warning on a secret list setting in the warning style", () => {
    render(
      <SettingField
        setting={setting({
          key: "adminlist",
          label: "Admins",
          type: "list",
          secret: true,
        })}
        value="********"
        edited={false}
        issue="Gone in 3.0: the game ignores it."
        severity="warning"
        disabled={false}
        onChange={() => {
          /* not used here */
        }}
        onReset={() => {
          /* not used here */
        }}
      />,
    );
    const note = screen.getByText("Gone in 3.0: the game ignores it.");
    expect(note.getAttribute("role")).toBe("status");
    expect(note.className).toContain("text-warning");
    expect(screen.queryByRole("alert")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Replace the list" }));
    const box = screen.getByLabelText("Admins") as HTMLTextAreaElement;
    expect(box.getAttribute("aria-invalid")).toBeNull();
    expect(box.getAttribute("aria-describedby")).toContain(note.id);
  });

  it("keeps the alert for an error on a secret list setting", () => {
    render(
      <SettingField
        setting={setting({
          key: "adminlist",
          label: "Admins",
          type: "list",
          secret: true,
        })}
        value={["1"]}
        edited={true}
        issue="One id is too short."
        disabled={false}
        onChange={() => {
          /* not used here */
        }}
        onReset={() => {
          /* not used here */
        }}
      />,
    );
    const note = screen.getByRole("alert");
    expect(note.textContent).toContain("One id is too short.");
    expect(note.className).toContain("text-error");
    expect(screen.queryByRole("status")).toBeNull();
    const box = screen.getByLabelText("Admins") as HTMLTextAreaElement;
    expect(box.getAttribute("aria-invalid")).toBe("true");
    expect(box.getAttribute("aria-describedby")).toContain(note.id);
  });

  // Test Engineer T3: the plain (non-secret) list field takes a warning
  // and an error apart the same way.
  it("renders a warning on a plain list setting in the warning style", () => {
    render(
      <SettingField
        setting={setting({ key: "mods", label: "Mods", type: "list" })}
        value={["a", "b"]}
        edited={false}
        issue="Gone in 3.0: the game ignores it."
        severity="warning"
        disabled={false}
        onChange={() => {
          /* not used here */
        }}
        onReset={() => {
          /* not used here */
        }}
      />,
    );
    const note = screen.getByText("Gone in 3.0: the game ignores it.");
    expect(note.getAttribute("role")).toBe("status");
    expect(note.className).toContain("text-warning");
    expect(screen.queryByRole("alert")).toBeNull();
    const input = screen.getByLabelText("Mods") as HTMLInputElement;
    expect(input.value).toBe("a, b");
    expect(input.getAttribute("aria-invalid")).toBeNull();
    expect(input.getAttribute("aria-describedby")).toContain(note.id);
  });

  it("keeps the alert for an error on a plain list setting", () => {
    render(
      <SettingField
        setting={setting({ key: "mods", label: "Mods", type: "list" })}
        value={["a", "a"]}
        edited={true}
        issue="Each item once."
        disabled={false}
        onChange={() => {
          /* not used here */
        }}
        onReset={() => {
          /* not used here */
        }}
      />,
    );
    const note = screen.getByRole("alert");
    expect(note.textContent).toContain("Each item once.");
    expect(note.className).toContain("text-error");
    expect(screen.queryByRole("status")).toBeNull();
    const input = screen.getByLabelText("Mods") as HTMLInputElement;
    expect(input.getAttribute("aria-invalid")).toBe("true");
    expect(input.getAttribute("aria-describedby")).toContain(note.id);
  });

  it("lets a screen word a secret field's help in its own way", () => {
    render(
      <SettingField
        setting={setting({
          key: "adminPassword",
          label: "Admin password",
          type: "string",
          secret: true,
        })}
        value=""
        edited={false}
        issue={undefined}
        secretHelp="Type the secret this run writes."
        disabled={false}
        onChange={() => {
          /* not used here */
        }}
        onReset={() => {
          /* not used here */
        }}
      />,
    );
    expect(screen.getByText("Type the secret this run writes.")).toBeTruthy();
    expect(screen.queryByText(/Leave empty to keep/)).toBeNull();
  });

  it("shows the edited marker and Reset hands the key back", () => {
    const onReset = vi.fn();
    render(
      <SettingField
        setting={setting({ default: 1 })}
        value={2}
        edited
        issue={undefined}
        disabled={false}
        onChange={() => {
          /* not used here */
        }}
        onReset={onReset}
      />,
    );
    expect(screen.getByText("Edited")).toBeTruthy();
    screen.getByRole("button", { name: "Reset" }).click();
    expect(onReset).toHaveBeenCalledWith("expRate");
  });

  it("masks a secret and keeps the stored value unless typed", () => {
    const onChange = vi.fn();
    render(
      <SettingField
        setting={setting({
          key: "adminPassword",
          label: "Admin password",
          type: "string",
          secret: true,
          default: null,
        })}
        value="••••••"
        edited={false}
        issue={undefined}
        disabled={false}
        onChange={onChange}
        onReset={() => {
          /* not used here */
        }}
      />,
    );
    const input = screen.getByLabelText("Admin password") as HTMLInputElement;
    expect(input.type).toBe("password");
    // AppSec P1 on PR 67: never the saved Dialwarden login in a game secret.
    expect(input.getAttribute("autocomplete")).toBe("new-password");
    expect(input.value).toBe("");
    expect(screen.getByText("Secret")).toBeTruthy();
    // X1: the badge names where the value is masked, and where it is not.
    expect(screen.getByText("Secret").getAttribute("title")).toBe(
      "Masked in the typed editor, diffs, presets, schedules, History, reports and notifications. The Raw editor (owner and admins) and app backups hold the file as stored.",
    );
    expect(
      screen.getByText(/Leave empty to keep the stored value/),
    ).toBeTruthy();
    fireEvent.change(input, { target: { value: "new-secret" } });
    expect(onChange).toHaveBeenCalledWith("adminPassword", "new-secret");
  });

  // Re-walk F5: Chrome wants each password field in a form of its own, with
  // a username; a page with several secrets logged "Multiple forms should
  // be contained in their own form elements".
  it("puts a secret in a form of its own, named by a hidden username", () => {
    const secret = (key: string, label: string) => (
      <SettingField
        key={key}
        setting={setting({ key, label, type: "string", secret: true })}
        value="••••••"
        edited={false}
        issue={undefined}
        disabled={false}
        onChange={vi.fn()}
        onReset={vi.fn()}
      />
    );
    render(
      <div>
        {secret("adminPassword", "Admin password")}
        {secret("serverPassword", "Server password")}
        <SettingField
          setting={setting({ key: "expRate", label: "Exp rate" })}
          value={1}
          edited={false}
          issue={undefined}
          disabled={false}
          onChange={vi.fn()}
          onReset={vi.fn()}
        />
      </div>,
    );
    const admin = screen.getByLabelText<HTMLInputElement>("Admin password");
    const server = screen.getByLabelText<HTMLInputElement>("Server password");
    const adminForm = admin.closest("form");
    expect(adminForm).not.toBeNull();
    expect(server.closest("form")).not.toBe(adminForm);
    expect(adminForm?.querySelectorAll('input[type="password"]')).toHaveLength(
      1,
    );
    const username = adminForm?.querySelector<HTMLInputElement>(
      'input[autocomplete="username"]',
    );
    expect(username?.value).toBe("Admin password");
    expect(username?.readOnly).toBe(true);
    expect(username?.tabIndex).toBe(-1);
    expect(username?.getAttribute("aria-hidden")).toBe("true");
    // A plain setting is in no form and asks the browser for nothing.
    const rate = screen.getByLabelText<HTMLInputElement>("Exp rate");
    expect(rate.closest("form")).toBeNull();
    expect(rate.getAttribute("autocomplete")).toBe("off");
    // The form only groups: a submit does nothing.
    expect(fireEvent.submit(adminForm as HTMLFormElement)).toBe(false);
  });

  it("never nests a secret's form in a form the page declared", () => {
    render(
      <form aria-label="Schedule">
        <FormScope>
          <SettingField
            setting={setting({
              key: "adminPassword",
              label: "Admin password",
              type: "string",
              secret: true,
            })}
            value="••••••"
            edited={false}
            issue={undefined}
            disabled={false}
            onChange={vi.fn()}
            onReset={vi.fn()}
          />
        </FormScope>
      </form>,
    );
    expect(document.querySelectorAll("form")).toHaveLength(1);
    expect(screen.getByLabelText("Admin password").closest("form")).toBe(
      screen.getByRole("form", { name: "Schedule" }),
    );
  });

  // Typing into a secret and clearing it again must not queue an empty
  // string: the server would write it over the stored secret (the code
  // review finding M6 of THE-2526).
  it("hands a cleared secret back instead of saving an empty string", () => {
    const onChange = vi.fn();
    const onReset = vi.fn();
    render(
      <SettingField
        setting={setting({
          key: "adminPassword",
          label: "Admin password",
          type: "string",
          secret: true,
          default: null,
        })}
        value="n"
        edited
        issue={undefined}
        disabled={false}
        onChange={onChange}
        onReset={onReset}
      />,
    );
    const input = screen.getByLabelText("Admin password") as HTMLInputElement;
    expect(input.value).toBe("n");
    fireEvent.change(input, { target: { value: "" } });
    expect(onReset).toHaveBeenCalledWith("adminPassword");
    expect(onChange).not.toHaveBeenCalled();
  });

  it("disables a panel-managed setting and keeps it visible", () => {
    render(
      <SettingField
        setting={setting({ panelManaged: true })}
        value={2}
        edited={false}
        issue={undefined}
        disabled={false}
        onChange={() => {
          /* not used here */
        }}
        onReset={() => {
          /* not used here */
        }}
      />,
    );
    const input = screen.getByLabelText("Exp rate") as HTMLInputElement;
    expect(input.disabled).toBe(true);
    expect(screen.getByText("Panel-managed")).toBeTruthy();
  });

  // Gate 2 N10 (Test Engineer G1 on PR 54): the Gone-in badge's tooltip
  // is the words of goneWords, which match the pack's note.
  it("titles the Gone-in badge as the game no longer using the setting", () => {
    render(
      <SettingField
        setting={setting({ removedIn: "3.0" })}
        value={2}
        edited={false}
        issue={undefined}
        disabled={false}
        onChange={() => {
          /* not used here */
        }}
        onReset={() => {
          /* not used here */
        }}
      />,
    );
    const badge = screen.getByText("Gone in 3.0");
    expect(badge.closest("[title]")?.getAttribute("title")).toBe(
      "Version 3.0 of the game no longer uses this setting. It stays in the file, and an edit changes only this line.",
    );
  });

  it("carries the restart badge and the gone-in warning", () => {
    render(
      <SettingField
        setting={setting({ restartRequired: true, removedIn: "28.0.0" })}
        value={2}
        edited={false}
        issue={undefined}
        disabled={false}
        onChange={() => {
          /* not used here */
        }}
        onReset={() => {
          /* not used here */
        }}
      />,
    );
    expect(screen.getByText("Restart")).toBeTruthy();
    expect(screen.getByText("Gone in 28.0.0")).toBeTruthy();
  });
});

describe("GroupSection", () => {
  const group = {
    name: "Rates",
    settings: [setting(), setting({ key: "palCapture", label: "Pal capture" })],
  };

  it("collapses and expands on phones and shows every field open on desktop", () => {
    const onChange = vi.fn();
    const { unmount } = render(
      <GroupSection
        group={group}
        values={{ expRate: 1, palCapture: 1 }}
        draft={{}}
        issues={new Map()}
        disabled={false}
        phone
        onChange={onChange}
        onReset={() => {
          /* not used here */
        }}
      />,
    );
    expect(screen.queryByLabelText("Exp rate")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Rates/ }));
    expect(screen.getByLabelText("Exp rate")).toBeTruthy();
    unmount();

    render(
      <GroupSection
        group={group}
        values={{ expRate: 1, palCapture: 1 }}
        draft={{}}
        issues={new Map()}
        disabled={false}
        phone={false}
        onChange={onChange}
        onReset={() => {
          /* not used here */
        }}
      />,
    );
    expect(screen.getByLabelText("Exp rate")).toBeTruthy();
    expect(screen.getByText("2 settings")).toBeTruthy();
  });

  // Responsiveness without a stopwatch: the field is memoised and the page
  // hands it stable handlers, so one keystroke re-renders the edited field
  // only, never the other 399. A wall-clock limit flaked on a loaded CI box
  // (238 and 276 ms against 200 ms) without any real slowdown; the render
  // count is what keeps the P10 target, and it does not depend on the box.
  it("re-renders only the edited field of 400 settings on a keystroke (the P10 target)", () => {
    const many: Setting[] = Array.from({ length: 400 }, (_, index) =>
      setting({
        key: `rate${index}`,
        label: `Rate ${index}`,
        type: "int",
        min: 0,
        max: 100,
      }),
    );
    const values: Record<string, unknown> = {};
    for (const item of many) {
      values[item.key] = 1;
    }
    // The harness holds the draft and stable handlers the way the
    // page does (useCallback in server-settings.tsx).
    function Harness() {
      const [draft, setDraft] = useState<Record<string, unknown>>({});
      const onChange = useCallback((key: string, value: unknown) => {
        setDraft((current) => ({ ...current, [key]: value }));
      }, []);
      const onReset = useCallback(() => {
        /* not used here */
      }, []);
      return (
        <GroupSection
          group={{ name: "Big", settings: many }}
          values={values}
          draft={draft}
          issues={new Map()}
          disabled={false}
          phone={false}
          onChange={onChange}
          onReset={onReset}
        />
      );
    }
    textFieldRenders.count = 0;
    const { container } = render(<Harness />);
    expect(textFieldRenders.count).toBe(400);
    const input = container.querySelector("#setting-rate217");
    if (!(input instanceof HTMLInputElement)) {
      throw new Error("the field of rate217 is missing");
    }
    // The first edit marks the field edited; the second is a plain
    // keystroke. Each re-renders the one field.
    for (const value of ["4", "42"]) {
      textFieldRenders.count = 0;
      fireEvent.change(input, { target: { value } });
      expect(input.value).toBe(value);
      expect(textFieldRenders.count).toBe(1);
    }
  }, 120_000);
});
