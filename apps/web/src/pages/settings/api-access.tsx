// API tokens (dev-work-plan P8-B screen 6), at /settings/tokens: every
// signed-in user makes, lists and revokes their own tokens. A token acts
// with a role at most the creator's; the value is shown once, with one copy
// action. Making one is Paid (apiTokens): on Free the page says tokens are
// stopped (every token answers 402 until a licence is active), renders the
// C1 upgrade hint and keeps the list and the revoke, and the switch back to
// Paid restores the form without a reload. A new token expires after 90
// days unless another expiry is chosen; no expiry is allowed with a warning
// (P10-A L23), and an expired token stays listed, marked, until revoked.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { KeyRound, Plus, Trash2 } from "lucide-react";
import { useState, type FormEvent, type ReactNode } from "react";
import { ApiError } from "../../api/client";
import { errorMessage, fieldErrors } from "../../api/errors";
import { entitlementQuery, p8keys, tokensQuery } from "../../api/queries";
import type {
  AssignableRole,
  PaymentRequiredBody,
  TokenView,
} from "../../api/schema";
import { rolesBelow, useSessionUser } from "../../api/session";
import { createToken, revokeToken } from "../../api/team";
import { RevealOnce, type Revealed } from "../../components/reveal-once";
import { roleSentence, RoleBadge, roleWord } from "../../components/role-badge";
import { UpgradeHint } from "../../components/upgrade-hint";
import { Alert } from "../../components/ui/alert";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { Card } from "../../components/ui/card";
import { ConfirmDialog } from "../../components/ui/dialog";
import { SelectField, TextField } from "../../components/ui/field";
import { ErrorState, RowsSkeleton } from "../../components/ui/states";
import { Table, Td, Th } from "../../components/ui/table";
import { useToast } from "../../components/ui/toast";
import { formatDate, formatDateTime } from "../../lib/format";
import { useMediaQuery } from "../../lib/use-media-query";

/** The table from 1280 px up (inside the settings layout); cards below. */
export const TABLE_QUERY = "(min-width: 1280px)";

const DAY_MS = 24 * 60 * 60 * 1000;

/** The expiry choices; 90 days is preselected (Delivery, 7 Dec). */
export const EXPIRY_CHOICES = [
  { value: "7", label: "7 days" },
  { value: "30", label: "30 days" },
  { value: "90", label: "90 days" },
  { value: "180", label: "180 days" },
  { value: "365", label: "1 year" },
  { value: "custom", label: "Custom date" },
  { value: "never", label: "No expiry" },
] as const;

export const DEFAULT_EXPIRY = "90";

/** YYYY-MM-DD of a time in the browser's own time zone. */
function localDate(time: number): string {
  const date = new Date(time);
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

/**
 * The expiresAt the server gets: now plus the chosen days, the end of a
 * custom day in the browser's time zone, or null for no expiry. Undefined
 * while a custom date is still empty.
 */
export function expiryOf(
  choice: string,
  customDate: string,
  now: number,
): string | null | undefined {
  if (choice === "never") return null;
  if (choice === "custom") {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(customDate)) return undefined;
    const end = new Date(`${customDate}T23:59:59`);
    return Number.isNaN(end.getTime()) ? undefined : end.toISOString();
  }
  return new Date(now + Number(choice) * DAY_MS).toISOString();
}

function expiryWords(expiresAt: string | null): string {
  return expiresAt === null
    ? "It never expires."
    : `It expires on ${formatDateTime(expiresAt)}.`;
}

/** The expiry of a listed token: a date, Expired, or the no-expiry mark. */
function ExpiryCell({ token }: { token: TokenView }) {
  if (token.expired) {
    return (
      <span className="flex flex-col items-start gap-1">
        <Badge kind="error">Expired</Badge>
        {token.expiresAt === null ? null : (
          <span className="font-mono text-xs text-fg-muted tabular">
            {formatDateTime(token.expiresAt)}
          </span>
        )}
      </span>
    );
  }
  if (token.expiresAt === null) {
    return <Badge kind="warning">No expiry</Badge>;
  }
  return (
    <span className="font-mono tabular">{formatDateTime(token.expiresAt)}</span>
  );
}

const USAGE =
  "Send it as Authorization: Bearer on API requests. A token never signs in, makes tokens or manages users, and it acts with its role at most, on the servers you may see.";

function CreateCard({
  actorRole,
  stopped,
  onRevealed,
}: {
  actorRole: string;
  stopped: PaymentRequiredBody | null;
  onRevealed: (revealed: Revealed) => void;
}) {
  const client = useQueryClient();
  const options = rolesBelow(actorRole);
  const [name, setName] = useState("");
  const [role, setRole] = useState<string>(options.at(-1) ?? "viewer");
  const [expiry, setExpiry] = useState<string>(DEFAULT_EXPIRY);
  const [customDate, setCustomDate] = useState("");
  const create = useMutation({
    mutationFn: (input: {
      name: string;
      role: AssignableRole;
      expiresAt: string | null;
    }) => createToken(input.name, input.role, input.expiresAt),
    // The value lives only in the reveal dialog: the finished mutation is
    // dropped from the cache at once instead of after the default gcTime.
    gcTime: 0,
    onSuccess: (made) => {
      void client.invalidateQueries({ queryKey: p8keys.tokens });
      setName("");
      setExpiry(DEFAULT_EXPIRY);
      setCustomDate("");
      onRevealed({
        title: "Your new API token",
        description: `${made.name}, acting as ${roleWord(made.role).toLowerCase()}. ${expiryWords(made.expiresAt)}`,
        label: "API token",
        value: made.token,
        note: USAGE,
      });
      create.reset();
    },
  });
  const payment =
    create.error instanceof ApiError ? create.error.paymentRequired : null;
  const fields = fieldErrors(create.error);
  // A date now or past is the server's 422 token_expiry_past: it belongs
  // to the expiry, not to the form as a whole.
  const pastExpiry =
    create.error instanceof ApiError &&
    create.error.code === "token_expiry_past"
      ? errorMessage(create.error)
      : undefined;
  const expiryError = pastExpiry ?? fields.get("expiresAt");
  const tomorrow = localDate(Date.now() + DAY_MS);
  const expiresAt = expiryOf(expiry, customDate, Date.now());
  const locked = stopped !== null || create.isPending;
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const chosen = options.find((option) => option === role);
    const at = expiryOf(expiry, customDate, Date.now());
    if (chosen === undefined || at === undefined) return;
    create.mutate({ name: name.trim(), role: chosen, expiresAt: at });
  };
  return (
    <Card
      title="New token"
      description="A name you will recognise, the role it acts with and when it stops working."
      aside={
        stopped !== null ? (
          <Badge kind="warning">Stopped on Free</Badge>
        ) : (
          <Badge kind="success">Ready</Badge>
        )
      }
    >
      {stopped !== null ? (
        <>
          <p className="text-sm text-fg">
            API tokens are stopped on the Free plan: no new token can be made
            and every existing one answers 402 until a licence is active. The
            list below stays, and a token can still be revoked.
          </p>
          <UpgradeHint body={stopped} />
        </>
      ) : null}
      {payment !== null && stopped === null ? (
        <UpgradeHint body={payment} />
      ) : null}
      {create.isError &&
      payment === null &&
      fields.size === 0 &&
      pastExpiry === undefined ? (
        <Alert kind="error">{errorMessage(create.error)}</Alert>
      ) : null}
      <form className="flex flex-col gap-4" onSubmit={submit} noValidate>
        <div className="grid grid-cols-1 gap-4 md:grid-cols-[minmax(0,1fr)_11rem_11rem]">
          <TextField
            id="token-name"
            label="Name"
            placeholder="Backup script on the game host"
            autoComplete="off"
            required
            maxLength={100}
            value={name}
            disabled={locked}
            error={fields.get("name")}
            onChange={(event) => {
              setName(event.target.value);
            }}
          />
          <SelectField
            id="token-role"
            label="Acts as"
            value={role}
            disabled={locked}
            options={options.map((option) => ({
              value: option,
              label: roleWord(option),
            }))}
            onChange={setRole}
            error={fields.get("role")}
          />
          <SelectField
            id="token-expiry"
            label="Expires"
            value={expiry}
            disabled={locked}
            options={EXPIRY_CHOICES.map((choice) => ({
              value: choice.value,
              label: choice.label,
            }))}
            onChange={(next) => {
              setExpiry(next);
              create.reset();
            }}
            error={expiry === "custom" ? undefined : expiryError}
          />
        </div>
        {expiry === "custom" ? (
          <div className="w-full md:w-56">
            <TextField
              id="token-expiry-date"
              label="Expiry date"
              type="date"
              min={tomorrow}
              required
              value={customDate}
              disabled={locked}
              help="The token stops working at the end of this day, your time."
              error={expiryError}
              onChange={(event) => {
                setCustomDate(event.target.value);
                create.reset();
              }}
            />
          </div>
        ) : null}
        {expiry === "never" ? (
          <Alert kind="warning" title="This token never expires">
            It works until someone revokes it. If it leaks, whoever holds it can
            use it for as long as it exists. Choose an expiry unless a
            long-running job really needs it, and revoke it when the job ends.
          </Alert>
        ) : null}
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:gap-4">
          <Button
            type="submit"
            variant="primary"
            size="lg"
            className="sm:h-10"
            loading={create.isPending}
            disabled={
              stopped !== null || name.trim() === "" || expiresAt === undefined
            }
            icon={<Plus className="size-4" aria-hidden="true" />}
          >
            Create token
          </Button>
          {expiresAt === undefined || expiresAt === null ? null : (
            <p className="text-xs text-fg-muted">
              Works until {formatDate(expiresAt)}.
            </p>
          )}
        </div>
      </form>
      <p className="text-xs text-fg-muted">
        {roleSentence(role)} At most your own role.
      </p>
    </Card>
  );
}

function TokenRow({
  token,
  onRevoke,
}: {
  token: TokenView;
  onRevoke: (token: TokenView) => void;
}) {
  return (
    <tr>
      <Td>
        <span className="font-medium text-fg">{token.name}</span>
      </Td>
      <Td>
        <RoleBadge role={token.role} />
      </Td>
      <Td mono>{token.prefix}…</Td>
      <Td mono className="whitespace-nowrap">
        {formatDateTime(token.createdAt)}
      </Td>
      <Td mono className="whitespace-nowrap">
        {token.lastUsedAt === null ? "Never" : formatDateTime(token.lastUsedAt)}
      </Td>
      <Td className="whitespace-nowrap">
        <ExpiryCell token={token} />
      </Td>
      <Td align="right">
        <Button
          size="md"
          variant="destructive"
          onClick={() => {
            onRevoke(token);
          }}
          icon={<Trash2 className="size-4" aria-hidden="true" />}
        >
          Revoke
        </Button>
      </Td>
    </tr>
  );
}

function TokenCard({
  token,
  onRevoke,
}: {
  token: TokenView;
  onRevoke: (token: TokenView) => void;
}) {
  return (
    <li className="flex flex-col gap-3 p-4">
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1">
          <span className="font-medium text-fg">{token.name}</span>
          <span className="font-mono text-xs text-fg-muted">
            {token.prefix}…
          </span>
        </div>
        <RoleBadge role={token.role} className="shrink-0" />
      </div>
      <dl className="flex flex-wrap gap-x-4 gap-y-0.5 text-xs text-fg-muted">
        <div className="flex gap-1">
          <dt>Made</dt>
          <dd className="font-mono text-fg tabular">
            {formatDateTime(token.createdAt)}
          </dd>
        </div>
        <div className="flex gap-1">
          <dt>Last used</dt>
          <dd className="font-mono text-fg tabular">
            {token.lastUsedAt === null
              ? "Never"
              : formatDateTime(token.lastUsedAt)}
          </dd>
        </div>
        <div className="flex items-center gap-1">
          <dt>Expires</dt>
          <dd className="text-fg">
            <ExpiryCell token={token} />
          </dd>
        </div>
      </dl>
      <Button
        size="md"
        variant="destructive"
        className="min-h-11 w-full sm:w-auto sm:self-end"
        onClick={() => {
          onRevoke(token);
        }}
        icon={<Trash2 className="size-4" aria-hidden="true" />}
      >
        Revoke
      </Button>
    </li>
  );
}

function ListCard() {
  const client = useQueryClient();
  const toast = useToast();
  const tokens = useQuery(tokensQuery());
  const table = useMediaQuery(TABLE_QUERY);
  const [revoking, setRevoking] = useState<TokenView | null>(null);
  const revoke = useMutation({
    mutationFn: (id: string) => revokeToken(id),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: p8keys.tokens });
      setRevoking(null);
      toast.push({ kind: "success", title: "Token revoked" });
    },
    onError: (error) => {
      toast.push({
        kind: "error",
        title: "The token was not revoked",
        description: errorMessage(error),
      });
    },
  });
  let body: ReactNode;
  if (tokens.isPending) {
    body = <RowsSkeleton rows={2} />;
  } else if (tokens.isError) {
    body = (
      <ErrorState
        message={errorMessage(tokens.error)}
        onRetry={() => {
          void tokens.refetch();
        }}
        retrying={tokens.isFetching}
      />
    );
  } else if (tokens.data.items.length === 0) {
    body = (
      <p className="flex items-center gap-2 text-sm text-fg-muted">
        <KeyRound className="size-5 shrink-0" aria-hidden="true" />
        No token yet. The first one appears here with its prefix once made.
      </p>
    );
  } else if (table) {
    body = (
      <Table label="API tokens">
        <thead>
          <tr>
            <Th>Name</Th>
            <Th>Acts as</Th>
            <Th>Prefix</Th>
            <Th>Made</Th>
            <Th>Last used</Th>
            <Th>Expires</Th>
            <Th align="right">Revoke</Th>
          </tr>
        </thead>
        <tbody>
          {tokens.data.items.map((token) => (
            <TokenRow key={token.id} token={token} onRevoke={setRevoking} />
          ))}
        </tbody>
      </Table>
    );
  } else {
    body = (
      <ul
        aria-label="API tokens"
        className="flex flex-col divide-y divide-border rounded-card border border-border bg-surface shadow-card"
      >
        {tokens.data.items.map((token) => (
          <TokenCard key={token.id} token={token} onRevoke={setRevoking} />
        ))}
      </ul>
    );
  }
  return (
    <Card
      title="Your tokens"
      description="Only the prefix is kept in the clear; the value was shown once."
    >
      {body}
      <ConfirmDialog
        open={revoking !== null}
        onOpenChange={(next) => {
          if (!next) setRevoking(null);
        }}
        title="Revoke this token?"
        description={
          revoking === null
            ? ""
            : `${revoking.name} stops working at once. Anything that uses it must get a new one.`
        }
        confirmLabel="Revoke"
        destructive
        loading={revoke.isPending}
        onConfirm={() => {
          if (revoking !== null) revoke.mutate(revoking.id);
        }}
      />
    </Card>
  );
}

export function ApiAccessPage() {
  const user = useSessionUser();
  const entitlement = useQuery(entitlementQuery());
  const [revealed, setRevealed] = useState<Revealed | null>(null);
  if (user === null) {
    return <RowsSkeleton rows={2} />;
  }
  const stopped: PaymentRequiredBody | null =
    entitlement.data !== undefined && !entitlement.data.features.apiTokens
      ? { error: "payment_required", plan: "free", feature: "apiTokens" }
      : null;
  return (
    <>
      <CreateCard
        actorRole={user.role}
        stopped={stopped}
        onRevealed={setRevealed}
      />
      <ListCard />
      <RevealOnce
        revealed={revealed}
        onDone={() => {
          setRevealed(null);
        }}
      />
    </>
  );
}
