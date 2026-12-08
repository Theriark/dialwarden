// Delete server (P10-E walk F4): the owner removes a server from Dialwarden
// (DELETE /api/v1/servers/:slug, owner only). A confirm dialog names the
// server and says what goes with it; then the Fleet, with a toast. The game
// server and its files are not touched.
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import { Trash2 } from "lucide-react";
import { useState } from "react";
import { removeServer } from "../api/changes";
import { errorMessage } from "../api/errors";
import { p4keys } from "../api/queries";
import { useIsOwner } from "../api/session";
import { Alert } from "./ui/alert";
import { Button } from "./ui/button";
import { ConfirmDialog } from "./ui/dialog";
import { useToast } from "./ui/toast";

export function DeleteServerButton({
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
      // The server's own answers go; the fleet and its lists are read again.
      client.removeQueries({ queryKey: p4keys.server(slug) });
      void client.invalidateQueries({ queryKey: p4keys.servers });
      toast.push({
        kind: "success",
        title: "Server deleted",
        description: `${name} is no longer in Dialwarden. Its files on the game host are unchanged.`,
      });
      await router.navigate({ to: "/" });
    },
  });
  if (!isOwner) return null;
  return (
    <>
      <Button
        variant="destructive"
        icon={<Trash2 className="size-4" aria-hidden="true" />}
        onClick={() => {
          remove.reset();
          setOpen(true);
        }}
      >
        Delete server
      </Button>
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
    </>
  );
}
