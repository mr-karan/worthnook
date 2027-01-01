import { useEffect, useRef, useState } from "react";
import { Sparkles, SquarePen, X } from "lucide-react";

import { askLedger, type AskMessage } from "@/api/ai";
import { Conversation, ConversationContent, ConversationEmptyState } from "@/components/ai-elements/conversation";
import { Loader } from "@/components/ai-elements/loader";
import { Message, MessageContent, MessageResponse } from "@/components/ai-elements/message";
import { PromptInput, PromptInputFooter, PromptInputSubmit, PromptInputTextarea } from "@/components/ai-elements/prompt-input";
import { Suggestion, Suggestions } from "@/components/ai-elements/suggestion";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Kbd } from "@/components/ui/kbd";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { useIsDesktop } from "@/hooks/useMediaQuery";
import { useAiEnabled } from "@/hooks/useSession";

export const ASSISTANT_SUGGESTIONS = [
  "Where do I stand this month?",
  "What did I spend on dining out?",
  "Which bills are due soon?",
  "How much is left to assign?",
];

/** The server caps a conversation at 30 messages; older turns drop off the front. */
const HISTORY_LIMIT = 30;

interface Turn {
  role: AskMessage["role"];
  content: string;
  /** Tool calls the answer made, as the server labels them, e.g. "budget_plan(2026-12)". */
  tools: string[];
}

/** One conversation per open drawer; the server stores none, so a reload starts afresh. */
function useAsk() {
  const [turns, setTurns] = useState<Turn[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const abort = useRef<AbortController | null>(null);

  const updateLast = (change: (turn: Turn) => Turn) =>
    setTurns((current) => [...current.slice(0, -1), change(current[current.length - 1]!)]);

  const send = async (text: string) => {
    const question = text.trim();
    if (!question || busy) return;
    const history: AskMessage[] = [...turns, { role: "user" as const, content: question, tools: [] }]
      .filter((turn) => turn.content.trim() !== "")
      .slice(-HISTORY_LIMIT)
      .map(({ role, content }) => ({ role, content }));
    setTurns((current) => [...current, { role: "user", content: question, tools: [] }, { role: "assistant", content: "", tools: [] }]);
    setError(null);
    setBusy(true);
    const controller = new AbortController();
    abort.current = controller;
    try {
      for await (const event of askLedger(history, controller.signal)) {
        // Words before it looks something up are not the answer.
        if (event.type === "tool") updateLast((turn) => ({ ...turn, content: "", tools: [...turn.tools, event.label] }));
        else if (event.type === "delta") updateLast((turn) => ({ ...turn, content: turn.content + event.text }));
        else if (event.type === "error") setError(event.message);
      }
    } catch (err) {
      if (!(err instanceof Error && err.name === "AbortError")) setError(err instanceof Error ? err.message : "The assistant could not answer.");
    } finally {
      abort.current = null;
      setBusy(false);
    }
  };

  const stop = () => abort.current?.abort();
  const restart = () => {
    stop();
    setTurns([]);
    setError(null);
  };
  useEffect(() => () => abort.current?.abort(), []);
  return { turns, busy, error, send, stop, restart };
}

export function Assistant({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const isDesktop = useIsDesktop();
  const body = <AssistantBody onClose={() => onOpenChange(false)} />;
  if (isDesktop) {
    return open ? (
      <aside aria-label="Assistant" className="my-2.5 me-2.5 flex w-[25rem] shrink-0 flex-col overflow-clip rounded-dialog border bg-card shadow-xs dark:shadow-none">
        {body}
      </aside>
    ) : null;
  }
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" showCloseButton={false} className="p-0 data-[side=right]:w-full data-[side=right]:sm:max-w-md">
        <SheetTitle className="sr-only">Assistant</SheetTitle>
        <SheetDescription className="sr-only">Ask about your money.</SheetDescription>
        {body}
      </SheetContent>
    </Sheet>
  );
}

function AssistantBody({ onClose }: { onClose: () => void }) {
  const aiEnabled = useAiEnabled();
  const { turns, busy, error, send, stop, restart } = useAsk();
  const [draft, setDraft] = useState("");
  const promptRef = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { promptRef.current?.focus(); }, []);
  const last = turns[turns.length - 1];
  const waiting = busy && last !== undefined && last.content === "" && last.tools.length === 0;

  const submit = (text: string) => {
    if (!text.trim() || busy) return;
    void send(text);
    setDraft("");
  };

  return (
    <div className="flex h-full min-h-0 flex-col"
      onKeyDown={(event) => {
        if (event.key === "Escape" && !event.defaultPrevented) {
          event.preventDefault();
          onClose();
        }
      }}>
      <header className="flex h-14 shrink-0 items-center gap-2.5 border-b px-4">
        <span className="grid size-7 place-items-center rounded-lg bg-primary text-primary-foreground"><Sparkles className="size-3.5" aria-hidden="true" /></span>
        <h2 className="sheet-title flex-1 text-base">Assistant</h2>
        {turns.length > 0 ? (
          <Button variant="ghost" size="icon-sm" onClick={restart} aria-label="New conversation">
            <SquarePen aria-hidden="true" />
          </Button>
        ) : null}
        <Button variant="ghost" size="icon-sm" onClick={onClose} aria-label="Close assistant">
          <X aria-hidden="true" />
        </Button>
      </header>

      {aiEnabled ? (
        <>
          <Conversation aria-label="Conversation">
            <ConversationContent>
              {turns.length === 0 ? (
                <ConversationEmptyState icon={<Sparkles className="size-6" aria-hidden="true" />}
                  title="Ask about your money" description="Answers come from your ledger. The assistant reads; it never changes anything.">
                  <Suggestions aria-label="Suggestions" className="justify-center">
                    {ASSISTANT_SUGGESTIONS.map((suggestion) => (
                      <Suggestion key={suggestion} suggestion={suggestion} onClick={submit} disabled={busy} />
                    ))}
                  </Suggestions>
                </ConversationEmptyState>
              ) : turns.map((turn, index) => (
                turn.role === "assistant" && turn.content === "" && turn.tools.length === 0 ? null : (
                  <Message key={index} from={turn.role}>
                    <MessageContent>
                      {turn.tools.length > 0 ? (
                        <span className="flex flex-wrap gap-1" aria-label="Looked up">
                          {turn.tools.map((label, toolIndex) => (
                            <Badge key={toolIndex} variant="outline" className="font-mono text-2xs font-normal text-muted-foreground">{label}</Badge>
                          ))}
                        </span>
                      ) : null}
                      {turn.content ? <MessageResponse>{turn.content}</MessageResponse> : null}
                    </MessageContent>
                  </Message>
                )
              ))}
              {waiting ? <Loader /> : null}
            </ConversationContent>
          </Conversation>

          {error ? (
            <Alert variant="destructive" className="mx-4 mb-2 w-auto">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          ) : null}

          <div className="shrink-0 border-t p-3">
            <PromptInput onSubmit={submit}>
              <PromptInputTextarea ref={promptRef} aria-label="Message the assistant" placeholder="Ask about your spending, plan or bills"
                value={draft} onChange={(event) => setDraft(event.target.value)} size="sm" className="min-h-(--touch)" />
              <PromptInputFooter className="pt-0">
                <span className="text-xs text-muted-foreground max-lg:invisible"><Kbd>⌘J</Kbd> to close</span>
                {busy ? (
                  <Button type="button" size="sm" variant="outline" onClick={stop}>Stop</Button>
                ) : (
                  <PromptInputSubmit aria-label="Send" disabled={!draft.trim()} />
                )}
              </PromptInputFooter>
            </PromptInput>
          </div>
        </>
      ) : (
        <div className="p-4">
          <Alert>
            <AlertTitle>The assistant is off</AlertTitle>
            <AlertDescription>
              This server has no AI model connected. Everything else in Worthnook works without it.
              An owner can turn it on in Settings, under Assistant.
            </AlertDescription>
          </Alert>
        </div>
      )}
    </div>
  );
}
