import { type ReactNode } from 'react';
import { useChat } from '@/hooks/useChat';
import { ChatPanel } from '@/components/chat/ChatPanel';
import { ChatMessage } from '@/components/chat/ChatMessage';
import { ChatInput } from '@/components/chat/ChatInput';
import { EmptyState, LoadingState } from '@/components/common/EmptyState';
import type { ImageAttachment } from '@/api/chat';
import '@/styles/header-fit.css';

export const NOTE_AGENT_ID = 'note-agent';

/**
 * NotesChat — the AI assistant column on the /notes page. Talks to OUR OWN
 * `note-agent` (a builtin embedded agent with the notes file tools) via the same
 * `useChat` + ChatPanel/ChatMessage/ChatInput stack the home page uses, so the
 * agent can actually read / search / edit / create notes in the vault.
 *
 * The conversation to display is OWNED BY THE PAGE (NotesPage resolves it via
 * useConversations — main chat or a named side chat started from the tree's
 * context menu). `activeNotePath` (the note currently open in the editor) is
 * surfaced to the agent as a one-line context hint on each send.
 */
export function NotesChat({ activeNotePath, headerLeft, conversationId }: {
  activeNotePath: string | null;
  /** Replaces the "Note Assistant" title — the pane's mode tabs live here when
   *  the chat column can also host a Claude Code session. */
  headerLeft?: ReactNode;
  /** Which note-agent conversation this pane talks to (null while the list loads). */
  conversationId: string | null;
}) {
  const chat = useChat(NOTE_AGENT_ID, conversationId);

  // `false` gives the words back to the box (ChatInput), which keeps them over a reload.
  const handleSend = (text: string, images?: ImageAttachment[]): Promise<boolean> => {
    // Surface the currently-open note so the agent knows what "this note" means
    // without the user having to name it.
    const hint = activeNotePath
      ? `\n\n[The user is currently viewing the note: ${activeNotePath.replace(/\.md$/, '')}]`
      : '';
    return chat.sendMessage(text + hint, undefined, images)
      .then((outcome) => outcome !== 'failed' && outcome !== 'dropped');
  };

  return (
    <div className="notes-chat">
      <div className="notes-chat-header" data-fit-header="">
        {headerLeft ?? <span className="notes-chat-title" data-fit-title="">Note Agent</span>}
        {chat.messages.length > 0 && (
          <button
            className="notes-chat-clear"
            onClick={chat.clearMessages}
            title="Clear conversation"
          >
            Clear
          </button>
        )}
      </div>

      {!conversationId ? (
        <LoadingState size="pane" title="Loading the notes chat…" />
      ) : (
        <>
          <ChatPanel messageCount={chat.messages.length} prependedRef={chat.prependedRef}>
            {chat.messages.length === 0 && !chat.isStreaming && (
              <EmptyState
                size="pane"
                title="No messages yet"
                hint="Ask about your notes, or have the assistant create and edit them."
                testId="notes-chat-empty"
              >
                <ul>
                  <li>“What did I write about X?”</li>
                  <li>“Summarize my reading-list note.”</li>
                  <li>“Add a todo to today's note.”</li>
                </ul>
              </EmptyState>
            )}
            {chat.messages.map((msg) => (
              <ChatMessage
                key={msg.key}
                role={msg.role}
                content={msg.content}
                blocks={'blocks' in msg ? msg.blocks : undefined}
                images={'images' in msg ? msg.images : undefined}
                timestamp={'timestamp' in msg ? msg.timestamp : undefined}
                source={'source' in msg ? msg.source : undefined}
                notification={'notification' in msg ? msg.notification : undefined}
                queued={'queued' in msg ? msg.queued : undefined}
                onCancel={msg.queued && msg.queueId != null ? () => chat.cancelQueuedMessage(msg.queueId!) : undefined}
                failed={'failed' in msg ? msg.failed : undefined}
                onRetry={msg.failed && msg.queueId != null ? () => chat.retryFailedMessage(msg.queueId!) : undefined}
              />
            ))}
            {chat.toolActivity && (
              <div className="chat-tool-activity text-sm text-muted">
                <span className="wn-spinner" style={{ marginRight: 8 }} />
                {chat.toolActivity.name}…
              </div>
            )}
          </ChatPanel>

          <div className="notes-chat-input">
            <ChatInput
              onSend={handleSend}
              onStop={chat.stopGeneration}
              isStreaming={chat.isStreaming}
              queueCount={chat.queueCount}
              showCommands={false}
              placeholder="Ask the note assistant…"
              draftKey={`draft:note-agent:${conversationId}`}
            />
          </div>
        </>
      )}
    </div>
  );
}
