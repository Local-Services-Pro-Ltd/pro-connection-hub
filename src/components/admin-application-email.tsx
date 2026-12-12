import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { emailApplicant } from "@/lib/applications.functions";
import { listApplicationConversation } from "@/lib/application-messages.functions";

/**
 * Write and send a message to a firm that applied, without leaving the page.
 * It goes out from the TradesmanFinder address and is recorded in History.
 */
export function AdminApplicationEmail({
  applicationId,
  email,
  contactName,
  reference,
  initial,
  onSent,
}: {
  applicationId: string;
  email: string;
  contactName: string | null;
  reference: string | null;
  /** A draft to start from, e.g. one written by the assistant. Still editable. */
  initial?: { subject: string; message: string } | null;
  onSent: () => void;
}) {
  const send = useServerFn(emailApplicant);
  const queryClient = useQueryClient();
  const [subject, setSubject] = useState(
    initial?.subject || `TradesmanFinder certification${reference ? ` (${reference})` : ""}`,
  );
  const [message, setMessage] = useState(initial?.message ?? "");
  const [reviewing, setReviewing] = useState(false);

  // Everything sent to and received from this firm on this page, oldest first.
  const loadConversation = useServerFn(listApplicationConversation);
  const conversation = useQuery({
    queryKey: ["admin-applications", "audit", "conversation", applicationId],
    queryFn: () => loadConversation({ data: { id: applicationId } }),
  });
  const entries = conversation.data?.entries ?? [];
  const repliesArriveHere = conversation.data?.repliesArriveHere ?? false;

  // The box grows with the message, so the whole email stays in view.
  const box = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.max(el.scrollHeight + 2, 320)}px`;
  }, [message, reviewing]);

  const firstName = (contactName ?? "").trim().split(/\s+/)[0] ?? "";
  const paragraphs = message
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean);

  const mutation = useMutation({
    mutationFn: () => send({ data: { id: applicationId, subject, message } }),
    onSuccess: (result) => {
      if (result.sent) {
        toast.success(`Email sent to ${result.to}`);
        setMessage("");
        setReviewing(false);
        onSent();
      } else {
        toast.error(
          `Not sent: ${result.to} has unsubscribed or bounced before, so we cannot email it.`,
        );
      }
      void queryClient.invalidateQueries({ queryKey: ["admin-applications", "audit"] });
    },
    onError: (error: Error) => toast.error(error.message || "The email could not be sent."),
  });

  const ready = subject.trim().length >= 3 && message.trim().length >= 10;
  const field =
    "w-full rounded-sm border border-border-strong bg-background px-3 py-2 text-sm text-foreground";

  return (
    <form
      className="mt-4 grid gap-3 border-t border-border pt-4"
      onSubmit={(event) => {
        event.preventDefault();
        // Enter in the subject box must not send: only the Send button on the
        // review screen does.
        if (reviewing && ready && !mutation.isPending) mutation.mutate();
      }}
    >
      <p className="text-sm text-muted-foreground">
        To <span className="font-medium text-foreground">{email}</span>, sent from TradesmanFinder.{" "}
        {repliesArriveHere
          ? "Replies come back to this page."
          : "Replies go to hello@tradesmanfinder.org."}{" "}
        The message is saved in this application's history.
      </p>
      {entries.length > 0 && (
        <details className="rounded-sm border border-border p-3 text-sm" open>
          <summary className="cursor-pointer font-medium">
            Conversation with this firm ({entries.length})
          </summary>
          <ul className="mt-3 grid gap-3">
            {entries.map((entry) => (
              <li
                key={entry.id}
                className={`rounded-sm border p-3 ${
                  entry.direction === "received" ? "border-primary bg-background" : "border-border"
                }`}
              >
                <p className="text-xs text-muted-foreground">
                  <span className="font-semibold text-foreground">
                    {entry.direction === "received" ? "Reply from the firm" : "You sent"}
                  </span>{" "}
                  · {new Date(entry.at).toLocaleString("en-GB")}
                  {entry.who ? ` · ${entry.who}` : ""}
                </p>
                {entry.direction === "received" && !entry.senderMatches && (
                  <p className="mt-1 text-xs font-medium text-destructive">
                    Sent from an address that is not the one on the application.
                  </p>
                )}
                {entry.subject && (
                  <p className="mt-1 font-medium text-foreground">{entry.subject}</p>
                )}
                <p className="mt-1 whitespace-pre-line text-foreground">{entry.body}</p>
                {entry.attachments.length > 0 && (
                  <p className="mt-2 text-xs text-muted-foreground">
                    Attached to their email: {entry.attachments.join(", ")}. Saved files are under
                    Checks &amp; documents, waiting for you to choose what each one is.
                  </p>
                )}
              </li>
            ))}
          </ul>
        </details>
      )}
      <label className="grid gap-1 text-sm">
        <span className="font-medium">Subject</span>
        <input
          className={field}
          value={subject}
          maxLength={150}
          onChange={(event) => setSubject(event.target.value)}
        />
      </label>
      {reviewing ? (
        <div className="grid gap-2">
          <p className="text-sm font-medium">This is what {email} will receive</p>
          <div className="rounded-md border border-border-strong bg-white p-6 text-[15px] leading-7 text-neutral-700">
            <p className="mb-4 text-xl font-semibold text-neutral-900">{subject}</p>
            {firstName ? <p className="mb-4">Hello {firstName},</p> : null}
            {paragraphs.map((paragraph, index) => (
              <p key={index} className="mb-4 whitespace-pre-line">
                {paragraph}
              </p>
            ))}
            <p className="mt-6 border-t border-neutral-200 pt-4 text-[13px] leading-6 text-neutral-500">
              This message is about your application to join TradesmanFinder
              {reference ? ` (reference ${reference})` : ""}. To answer, reply to this email.
            </p>
          </div>
          <p className="text-xs text-muted-foreground">
            The real email also carries the TradesmanFinder logo at the top and the company details
            at the bottom.
          </p>
        </div>
      ) : (
        <label className="grid gap-1 text-sm">
          <span className="font-medium">Message</span>
          <textarea
            ref={box}
            className={`${field} min-h-80 resize-y text-base leading-7`}
            value={message}
            maxLength={4000}
            placeholder="Write your message. The email starts with “Hello” and the contact's first name. Leave a blank line between paragraphs."
            onChange={(event) => setMessage(event.target.value)}
          />
        </label>
      )}
      <div className="flex flex-wrap items-center gap-3">
        {reviewing ? (
          <>
            <button
              type="submit"
              disabled={!ready || mutation.isPending}
              className="rounded-sm bg-primary px-4 py-2 font-display text-xs font-semibold uppercase tracking-widest text-primary-foreground disabled:opacity-50"
            >
              {mutation.isPending ? "Sending…" : "Send email"}
            </button>
            <button
              type="button"
              onClick={() => setReviewing(false)}
              disabled={mutation.isPending}
              className="rounded-sm border border-border-strong px-4 py-2 font-display text-xs font-semibold uppercase tracking-widest hover:border-primary hover:text-primary"
            >
              Back to editing
            </button>
          </>
        ) : (
          <button
            type="button"
            disabled={!ready}
            onClick={() => setReviewing(true)}
            className="rounded-sm bg-primary px-4 py-2 font-display text-xs font-semibold uppercase tracking-widest text-primary-foreground disabled:opacity-50"
          >
            Review before sending
          </button>
        )}
        <span className="text-xs text-muted-foreground">{message.trim().length} / 4,000</span>
      </div>
    </form>
  );
}
