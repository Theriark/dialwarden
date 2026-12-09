// Delete server (P10-E walk F4): the owner removes a server from Dialwarden
// (DELETE /api/v1/servers/:slug, owner only). It sits in a Danger zone at
// the end of the server's Settings page, outlined rather than filled, so it
// is never the first control on the page (Code Reviewer, PR 51). A confirm
// dialog names the server and says what goes with it; then the Fleet, with
// a toast. The game server and its files are not touched.
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import { Trash2 } from "lucide-react";
import { useState } from "react";
import { removeServer } from "../api/changes";
import { errorMessage } from "../api/errors";
import { p4keys } from "../api/queries";
import type { ServerList } from "../api/schema";
import { useIsOwner } from "../api/session";
import { Alert } from "./ui/alert";
import { Button } from "./ui/button";
import { Card } from "./ui/card";
import { ConfirmDialog } from "./ui/dialog";
import { useToast } from "./ui/toast";

export function DeleteServerCard({
  slug,
  name,
}: {
  slug: string;
  name: string;
}) {
  const isOwner = useIsOwner();
  const client = useQueryClient();
  const router = useRouter();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const remove = useMutation({
    mutationFn: () => removeServer(slug),
    onSuccess: async () => {
      setOpen(false);
      // Off this server's pages first: while they are mounted, dropping or
      // invalidating its answers (["servers", slug, ...]: the server, its
      // settings, history, status, hooks) refetches them, and the gone
      // server answers 404 (Gate 2 N4). Then its answers go and the fleet
      // is read again.
      await client.cancelQueries({ queryKey: p4keys.server(slug) });
      // The fleet renders from the cached list first: without the server
      // in it, no card asks for the gone server's history or status.
      client.setQueryData<ServerList>(p4keys.servers, (current) =>
        current === undefined
          ? current
          : {
              ...current,
              items: current.items.filter((item) => item.id !== slug),
            },
      );
      await router.navigate({ to: "/" });
      client.removeQueries({ queryKey: p4keys.server(slug) });
      void client.invalidateQueries({
        queryKey: p4keys.servers,
        // Only the list: anything of the deleted server is gone already.
        predicate: (query) => query.queryKey[1] !== slug,
      });
      toast.push({
        kind: "success",
        title: "Server deleted",
        description: `${name} is no longer in Dialwarden. Its files on the game host are unchanged.`,
      });
    },
  });
  if (!isOwner) return null;
  return (
    <Card
      title="Danger zone"
      description="Delete this server from Dialwarden. Its history, stored versions, hooks and grants go with it; the game server and its files stay as they are."
      className="mt-6"
    >
      <div>
        <Button
          variant="destructive-outline"
          icon={<Trash2 className="size-4" aria-hidden="true" />}
          onClick={() => {
            remove.reset();
            setOpen(true);
          }}
        >
          Delete server
        </Button>
      </div>
      <ConfirmDialog
        open={open}
        onOpenChange={(next) => {
          if (!remove.isPending) setOpen(next);
        }}
        title={`Delete ${name}?`}
        description="Dialwarden forgets this server: its change history, stored versions, hooks and grants go with it. The game server and its files stay as they are."
        confirmLabel="Delete server"
        destructive
        loading={remove.isPending}
        onConfirm={() => {
          remove.mutate();
        }}
      >
        {remove.isError ? (
          <Alert kind="error">{errorMessage(remove.error)}</Alert>
        ) : null}
      </ConfirmDialog>
    </Card>
  );
}
