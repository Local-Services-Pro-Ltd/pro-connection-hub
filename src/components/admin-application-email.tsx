import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { emailApplicant } from "@/lib/applications.functions";

/**
 * Write and send a message to a firm that applied, without leaving the page.
 * It goes out from the TradesmanFinder address and is recorded in History.
 */
export function AdminApplicationEmail({
  applicationId,
  email,
  reference,
  onSent,
}: {
  applicationId: string;
  email: string;
  reference: string | null;
  onSent: () => void;
}) {
  const send = useServerFn(emailApplicant);
  const queryClient = useQueryClient();
  const [subject, setSubject] = useState(
    `TradesmanFinder certification${reference ? ` (${reference})` : ""}`,
  );
  const [message, setMessage] = useState("");

  const mutation = useMutation({
    mutationFn: () => send({ data: { id: applicationId, subject, message } }),
    onSuccess: (result) => {
      if (result.sent) {
        toast.success(`Email sent to ${result.to}`);
        setMessage("");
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
        if (ready && !mutation.isPending) mutation.mutate();
      }}
    >
      <p className="text-sm text-muted-foreground">
        To <span className="font-medium text-foreground">{email}</span>, sent from TradesmanFinder.
        Replies go to hello@tradesmanfinder.org. The message is saved in this application's history.
      </p>
      <label className="grid gap-1 text-sm">
        <span className="font-medium">Subject</span>
        <input
          className={field}
          value={subject}
          maxLength={150}
          onChange={(event) => setSubject(event.target.value)}
        />
      </label>
      <label className="grid gap-1 text-sm">
        <span className="font-medium">Message</span>
        <textarea
          className={`${field} min-h-40`}
          value={message}
          maxLength={4000}
          placeholder="Write your message. The email starts with “Hello” and the contact's first name."
          onChange={(event) => setMessage(event.target.value)}
        />
      </label>
      <div className="flex flex-wrap items-center gap-3">
        <button
          type="submit"
          disabled={!ready || mutation.isPending}
          className="rounded-sm bg-primary px-4 py-2 font-display text-xs font-semibold uppercase tracking-widest text-primary-foreground disabled:opacity-50"
        >
          {mutation.isPending ? "Sending…" : "Send email"}
        </button>
        <span className="text-xs text-muted-foreground">{message.trim().length} / 4,000</span>
      </div>
    </form>
  );
}
