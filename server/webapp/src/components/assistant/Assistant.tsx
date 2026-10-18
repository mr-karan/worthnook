import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { useQueryClient } from "@tanstack/react-query";
import { Chat, useChat } from "@ai-sdk/react";
import {
  DefaultChatTransport,
  getToolName,
  isToolUIPart,
  lastAssistantMessageIsCompleteWithApprovalResponses,
  lastAssistantMessageIsCompleteWithToolCalls,
  type UIMessage,
} from "ai";
import { Sparkles, SquarePen, X } from "lucide-react";

import { useAccounts } from "@/api/accounts";
import { useCategories } from "@/api/categories";
import { useUsers } from "@/api/users";
import { Conversation, ConversationContent, ConversationEmptyState } from "@/components/ai-elements/conversation";
import {
  Confirmation,
  ConfirmationAccepted,
  ConfirmationAction,
  ConfirmationActions,
  ConfirmationRejected,
  ConfirmationRequest,
  ConfirmationTitle,
} from "@/components/ai-elements/confirmation";
import { Loader } from "@/components/ai-elements/loader";
import { Message, MessageContent, MessageResponse } from "@/components/ai-elements/message";
import {
  PromptInput,
  PromptInputFooter,
  PromptInputSubmit,
  PromptInputTextarea,
} from "@/components/ai-elements/prompt-input";
import { Suggestion, Suggestions } from "@/components/ai-elements/suggestion";
import { Tool, ToolContent, ToolHeader, ToolInput, ToolOutput } from "@/components/ai-elements/tool";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Kbd } from "@/components/ui/kbd";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { useIsDesktop } from "@/hooks/useMediaQuery";
import { useSignedIn } from "@/hooks/useSession";
import { UNAUTHORIZED_EVENT } from "@/lib/api";
import { CLIENT_TOOLS, runClientTool, type ClientToolDeps } from "./clientTools";
import { toolTitle, WRITE_TOOLS, type Lookup } from "./toolText";

export const ASSISTANT_SUGGESTIONS = [
  "Where do I stand this month?",
  "What did I spend on dining out?",
  "Log 450 swiggy yesterday",
  "Which card bill is due?",
];

const CHAT_PATH = "/api/v1/assistant/chat";

function failureText(error: Error): string {
  try {
    const body: unknown = JSON.parse(error.message);
    if (body && typeof body === "object" && "error" in body && typeof body.error === "string") return body.error;
  } catch {
    // Not a JSON error body: the transport's own message stands.
  }
  return error.message || "The assistant could not answer.";
}

type Handlers = { deps: ClientToolDeps; onWrite: () => void };

/**
 * One conversation per browser tab. The Chat instance outlives the panel's
 * open and close, and the server keeps no copy: a reload starts afresh.
 */
function createChat(handlers: React.RefObject<Handlers>) {
  const chat: Chat<UIMessage> = new Chat<UIMessage>({
    transport: new DefaultChatTransport({
      api: CHAT_PATH,
      credentials: "same-origin",
      fetch: async (input, init) => {
        const response = await fetch(input, init);
        if (response.status === 401) window.dispatchEvent(new Event(UNAUTHORIZED_EVENT));
        return response;
      },
    }),
    sendAutomaticallyWhen: (options) =>
      lastAssistantMessageIsCompleteWithToolCalls(options) || lastAssistantMessageIsCompleteWithApprovalResponses(options),
    onToolCall: ({ toolCall }) => {
      if (toolCall.dynamic || !CLIENT_TOOLS.has(toolCall.toolName)) return;
      const args = toolCall.input && typeof toolCall.input === "object" ? toolCall.input as Record<string, unknown> : {};
      try {
        const done = runClientTool(toolCall.toolName, args, handlers.current.deps);
        void chat.addToolOutput({ tool: toolCall.toolName, toolCallId: toolCall.toolCallId, output: { done } });
      } catch (error) {
        void chat.addToolOutput({
          tool: toolCall.toolName, toolCallId: toolCall.toolCallId, state: "output-error",
          errorText: error instanceof Error ? error.message : "The page could not do that.",
        });
      }
    },
    onFinish: ({ message }) => {
      const wrote = message.parts.some((part) => isToolUIPart(part) && part.state === "output-available" && WRITE_TOOLS.has(getToolName(part)));
      if (wrote) handlers.current.onWrite();
    },
  });
  return chat;
}

export function Assistant({
  open,
  onOpenChange,
  onOpenLogExpense,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onOpenLogExpense: (line: string) => void;
}) {
  const isDesktop = useIsDesktop();
  const connected = useSignedIn();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const accounts = useAccounts(connected);
  const categories = useCategories(connected);
  const lookup = useMemo<Lookup>(() => {
    const accountById = new Map((accounts.data ?? []).map((account) => [account.id, account]));
    const categoryById = new Map((categories.data ?? []).map((category) => [category.id, category.name]));
    return {
      account: (id) => typeof id === "string" ? accountById.get(id) : undefined,
      category: (id) => typeof id === "string" ? categoryById.get(id) : undefined,
    };
  }, [accounts.data, categories.data]);
  const current: Handlers = {
    deps: { navigate: (to) => void navigate(to), openLogExpense: onOpenLogExpense, lookup },
    onWrite: () => void queryClient.invalidateQueries(),
  };
  const handlers = useRef(current);
  handlers.current = current;
  const [chat, setChat] = useState(() => createChat(handlers));

  const body = (
    <AssistantBody
      chat={chat}
      lookup={lookup}
      onClose={() => onOpenChange(false)}
      onRestart={() => setChat(createChat(handlers))}
    />
  );

  if (isDesktop) {
    return open ? (
      <aside aria-label="Assistant" className="flex w-[25rem] shrink-0 flex-col border-l bg-background">
        {body}
      </aside>
    ) : null;
  }
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" showCloseButton={false} className="p-0 data-[side=right]:w-full data-[side=right]:sm:max-w-md">
        <SheetTitle className="sr-only">Assistant</SheetTitle>
        <SheetDescription className="sr-only">Ask about your money or tell Worthnook what to do.</SheetDescription>
        {body}
      </SheetContent>
    </Sheet>
  );
}

function AssistantBody({
  chat,
  lookup,
  onClose,
  onRestart,
}: {
  chat: Chat<UIMessage>;
  lookup: Lookup;
  onClose: () => void;
  onRestart: () => void;
}) {
  const connected = useSignedIn();
  const users = useUsers(connected);
  const { messages, sendMessage, addToolApprovalResponse, status, error, stop, clearError } = useChat({ chat });
  const [draft, setDraft] = useState("");
  const busy = status === "submitted" || status === "streaming";
  const promptRef = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { promptRef.current?.focus(); }, []);

  const send = (text: string) => {
    const message = text.trim();
    if (!message || busy) return;
    clearError();
    void sendMessage({ text: message });
    setDraft("");
  };

  return (
    <div
      className="flex h-full min-h-0 flex-col"
      onKeyDown={(event) => {
        if (event.key === "Escape" && !event.defaultPrevented) {
          event.preventDefault();
          onClose();
        }
      }}
    >
      <header className="flex h-14 shrink-0 items-center gap-2 border-b px-4">
        <Sparkles className="size-4 text-muted-foreground" aria-hidden="true" />
        <h2 className="flex-1 text-sm font-semibold">Assistant</h2>
        {messages.length > 0 ? (
          <Button variant="ghost" size="icon-sm" onClick={onRestart} aria-label="New conversation" disabled={busy}>
            <SquarePen aria-hidden="true" />
          </Button>
        ) : null}
        <Button variant="ghost" size="icon-sm" onClick={onClose} aria-label="Close assistant">
          <X aria-hidden="true" />
        </Button>
      </header>

      {users.aiEnabled ? (
        <>
          <Conversation aria-label="Conversation">
            <ConversationContent>
              {messages.length === 0 ? (
                <ConversationEmptyState
                  icon={<Sparkles className="size-6" aria-hidden="true" />}
                  title="Ask about your money"
                  description="Answers come from your ledger. Nothing is saved until you approve it."
                >
                  <Suggestions aria-label="Suggestions" className="justify-center">
                    {ASSISTANT_SUGGESTIONS.map((suggestion) => (
                      <Suggestion key={suggestion} suggestion={suggestion} onClick={send} disabled={busy} />
                    ))}
                  </Suggestions>
                </ConversationEmptyState>
              ) : (
                messages.map((message) => (
                  <ChatMessage key={message.id} message={message} lookup={lookup}
                    onAnswer={(id, approved) => void addToolApprovalResponse({ id, approved })} />
                ))
              )}
              {status === "submitted" ? <Loader /> : null}
            </ConversationContent>
          </Conversation>

          {error ? (
            <Alert variant="destructive" className="mx-4 mb-2 w-auto">
              <AlertDescription>{failureText(error)}</AlertDescription>
            </Alert>
          ) : null}

          <div className="shrink-0 border-t p-3">
            <PromptInput onSubmit={send}>
              <PromptInputTextarea
                ref={promptRef}
                aria-label="Message the assistant"
                placeholder="Ask, or tell it what to log"
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
                className="min-h-11 py-3 text-sm md:text-sm"
              />
              <PromptInputFooter className="pt-0">
                <span className="text-xs text-muted-foreground max-lg:invisible"><Kbd>⌘J</Kbd> to close</span>
                {busy ? (
                  <Button type="button" size="sm" variant="outline" onClick={() => void stop()}>Stop</Button>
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
              This server has no AI model connected. Everything else in Worthnook works without
              it. Ask whoever runs this server to add a model key; the setup is in the{" "}
              <a className="underline underline-offset-4" href="https://worthnook.app/docs/configuration/#ai" target="_blank" rel="noreferrer">
                configuration guide
              </a>.
            </AlertDescription>
          </Alert>
        </div>
      )}
    </div>
  );
}

function ChatMessage({
  message,
  lookup,
  onAnswer,
}: {
  message: UIMessage;
  lookup: Lookup;
  onAnswer: (approvalId: string, approved: boolean) => void;
}) {
  return (
    <Message from={message.role}>
      <MessageContent>
        {message.parts.map((part, index) => {
          if (part.type === "text") return part.text ? <MessageResponse key={index}>{part.text}</MessageResponse> : null;
          if (!isToolUIPart(part)) return null;
          const name = getToolName(part);
          const args = part.input && typeof part.input === "object" ? part.input as Record<string, unknown> : {};
          const title = toolTitle(name, args, lookup);
          const approval = "approval" in part ? part.approval : undefined;
          const done = part.state === "output-available" && CLIENT_TOOLS.has(name) && part.output && typeof part.output === "object" && "done" in part.output
            ? String(part.output.done) : undefined;
          return (
            <div key={part.toolCallId} className="flex flex-col gap-2">
              <Tool>
                <ToolHeader title={title} state={part.state} />
                <ToolOutput summary={done} errorText={part.state === "output-error" ? part.errorText : undefined} />
                <ToolContent>
                  <ToolInput input={part.input} />
                </ToolContent>
              </Tool>
              {approval ? (
                <Confirmation approval={approval} state={part.state}>
                  <ConfirmationTitle>
                    <ConfirmationRequest>Approve this change? {title}.</ConfirmationRequest>
                    <ConfirmationAccepted>You approved: {title}.</ConfirmationAccepted>
                    <ConfirmationRejected>You declined: {title}.</ConfirmationRejected>
                  </ConfirmationTitle>
                  <ConfirmationActions>
                    <ConfirmationAction variant="outline" onClick={() => onAnswer(approval.id, false)}>Decline</ConfirmationAction>
                    <ConfirmationAction onClick={() => onAnswer(approval.id, true)}>Approve</ConfirmationAction>
                  </ConfirmationActions>
                </Confirmation>
              ) : null}
            </div>
          );
        })}
      </MessageContent>
    </Message>
  );
}
