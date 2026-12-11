// Submits a grouping form and reports what happened: whether the native
// submit was prevented, and the non-GET requests it sent (PR 67, L1).
import { fireEvent } from "@testing-library/react";

export async function submitAndWatch(
  form: HTMLFormElement,
  fetchMock: { mock: { calls: unknown[][] } },
): Promise<{ prevented: boolean; sent: string[] }> {
  const before = fetchMock.mock.calls.length;
  const prevented = !fireEvent.submit(form);
  await new Promise((resolve) => setTimeout(resolve, 50));
  const sent = fetchMock.mock.calls
    .slice(before)
    .map((call) =>
      ((call[1] as RequestInit | undefined)?.method ?? "GET").toUpperCase(),
    )
    .filter((method) => method !== "GET");
  return { prevented, sent };
}
