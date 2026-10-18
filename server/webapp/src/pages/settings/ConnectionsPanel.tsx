import { useState } from "react";

import { useConnections, useDisconnect, type Connection } from "@/api/connections";
import { ErrorState } from "@/components/states";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Empty, EmptyDescription } from "@/components/ui/empty";
import { FieldError } from "@/components/ui/field";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "@/components/ui/toast";

function formatDay(ms: number): string {
  return new Date(ms).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });
}

export function ConnectionsPanel() {
  const connections = useConnections();
  const [ending, setEnding] = useState<Connection | null>(null);

  return (
    <Card aria-labelledby="connections-heading">
      <CardHeader>
        <CardTitle><h2 id="connections-heading">Connected assistants</h2></CardTitle>
        <CardDescription>Assistants you connected from their own app. A new password disconnects all of them. API keys stay.</CardDescription>
      </CardHeader>
      <CardContent>
        {connections.isPending ? (
          <div role="status" aria-label="Loading connected assistants" className="flex flex-col gap-2">
            <Skeleton className="h-8 w-full" />
          </div>
        ) : connections.isError ? (
          <ErrorState title="Could not load connected assistants." message={connections.error.message} onRetry={() => void connections.refetch()} />
        ) : connections.data.length === 0 ? (
          <Empty>
            <EmptyDescription>No connected assistants.</EmptyDescription>
            <EmptyDescription>Add this server's /mcp address in your assistant to connect it.</EmptyDescription>
          </Empty>
        ) : (
          <ul className="divide-y" aria-label="Connected assistants">
            {connections.data.map((connection) => (
              <li key={connection.clientId} className="flex flex-col gap-2 py-4 first:pt-0 last:pb-0">
                <div className="flex items-start justify-between gap-3">
                  <div className="flex min-w-0 flex-col">
                    <span className="font-medium wrap-anywhere">{connection.client.name}</span>
                    <span className="text-xs text-muted-foreground wrap-anywhere">
                      {connection.client.kind === "metadata_document" ? connection.client.host : "Name supplied by the client"}
                      {` · Connected ${formatDay(connection.connectedAt)}`}
                    </span>
                  </div>
                  <Button size="sm" variant="ghost" onClick={() => setEnding(connection)} aria-label={`Disconnect ${connection.client.name}`}>
                    Disconnect
                  </Button>
                </div>
                <div role="group" className="flex flex-wrap gap-1" aria-label="Permissions">
                  {connection.scopes.map((scope) => <Badge key={scope} variant="outline">{scope}</Badge>)}
                  {connection.mayRefresh ? <Badge variant="secondary">stays connected</Badge> : null}
                </div>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
      <DisconnectDialog connection={ending} onClose={() => setEnding(null)} />
    </Card>
  );
}

function DisconnectDialog({ connection, onClose }: { connection: Connection | null; onClose: () => void }) {
  const disconnect = useDisconnect();
  const [failure, setFailure] = useState("");

  function close() {
    if (disconnect.isPending) return;
    setFailure("");
    onClose();
  }

  function confirm(target: Connection) {
    setFailure("");
    disconnect.mutate(target.clientId, {
      onSuccess: () => {
        toast.add({ title: `Disconnected ${target.client.name}.`, type: "success" });
        onClose();
      },
      onError: (err) => setFailure(err instanceof Error ? err.message : "Could not disconnect. Try again."),
    });
  }

  return (
    <AlertDialog open={connection !== null} onOpenChange={(next) => (next ? undefined : close())}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Disconnect {connection?.client.name}?</AlertDialogTitle>
          <AlertDialogDescription>
            It stops at its next request. To use it again, connect it again from the assistant. Other assistants and API keys keep working.
          </AlertDialogDescription>
        </AlertDialogHeader>
        {failure ? <FieldError role="alert">{failure}</FieldError> : null}
        <AlertDialogFooter className="flex-row justify-end border-t pt-4">
          <Button type="button" variant="ghost" onClick={close}>Cancel</Button>
          <Button type="button" variant="destructive" disabled={disconnect.isPending} onClick={() => connection && confirm(connection)}>
            {disconnect.isPending ? "Disconnecting…" : "Disconnect"}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
