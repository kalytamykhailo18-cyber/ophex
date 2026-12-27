import { IconAlert } from "@/components/icons";

/**
 * Inline field error message (§136). Renders nothing when there is no message,
 * so callers can pass `errorFor(name)` directly. The `id` must match the
 * input's `aria-describedby` (fieldProps wires this automatically).
 */
export function FieldError({ id, message }: { id: string; message?: string }) {
  if (!message) return null;
  return (
    <p id={id} role="alert" className="field-error anim-field">
      <IconAlert className="mt-[1px] h-3.5 w-3.5 shrink-0" />
      <span>{message}</span>
    </p>
  );
}
