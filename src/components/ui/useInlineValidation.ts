"use client";

import { useCallback, useMemo, useRef, useState } from "react";

/**
 * A validator returns an error message string when the value is invalid,
 * or null when it is acceptable. It receives the field's current value and a
 * snapshot of every registered field's value (so a field can validate against
 * another, e.g. confirm-password).
 */
export type FieldValidator = (value: string, all: Record<string, string>) => string | null;
export type FieldValidators = Record<string, FieldValidator>;

/**
 * Lightweight client-side inline validation for server-action forms (§136).
 *
 * - validates a field on blur and, once it has been touched, on every change
 *   (so an error clears the moment the user fixes it);
 * - on submit, validates everything, reveals all messages, and focuses the
 *   first invalid field; return false from the submit guard to block the
 *   server action;
 * - exposes `fieldProps(name)` for aria-invalid / aria-describedby wiring.
 *
 * Field values are read straight from the DOM via the form ref, so inputs stay
 * uncontrolled and the server action keeps receiving the native FormData.
 */
export function useInlineValidation(validators: FieldValidators, errorIdPrefix = "") {
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [touched, setTouched] = useState<Record<string, boolean>>({});
  const formRef = useRef<HTMLFormElement>(null);

  const names = useMemo(() => Object.keys(validators), [validators]);

  const readValues = useCallback((): Record<string, string> => {
    const form = formRef.current;
    const out: Record<string, string> = {};
    if (!form) return out;
    for (const name of names) {
      const el = form.elements.namedItem(name) as
        | HTMLInputElement
        | HTMLSelectElement
        | HTMLTextAreaElement
        | null;
      out[name] = el ? String(el.value ?? "") : "";
    }
    return out;
  }, [names]);

  const runField = useCallback(
    (name: string) => {
      const validator = validators[name];
      if (!validator) return null;
      const all = readValues();
      const msg = validator(all[name] ?? "", all);
      setErrors((prev) => {
        if (msg) {
          if (prev[name] === msg) return prev;
          return { ...prev, [name]: msg };
        }
        if (!(name in prev)) return prev;
        const next = { ...prev };
        delete next[name];
        return next;
      });
      return msg;
    },
    [validators, readValues],
  );

  const onBlur = useCallback(
    (e: React.FocusEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => {
      const name = e.target.name;
      if (!name || !validators[name]) return;
      setTouched((prev) => (prev[name] ? prev : { ...prev, [name]: true }));
      runField(name);
    },
    [validators, runField],
  );

  const onChange = useCallback(
    (e: React.FormEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => {
      const name = (e.target as HTMLInputElement).name;
      if (!name || !validators[name]) return;
      // Only re-validate on change after the field has been touched, so we
      // never show an error while the user is still typing their first value.
      if (touched[name]) runField(name);
    },
    [validators, runField, touched],
  );

  /** Validate every field; focus the first invalid one. Returns true if valid. */
  const validateAll = useCallback((): boolean => {
    const all = readValues();
    const next: Record<string, string> = {};
    for (const name of names) {
      const msg = validators[name](all[name] ?? "", all);
      if (msg) next[name] = msg;
    }
    setErrors(next);
    setTouched(Object.fromEntries(names.map((n) => [n, true])));
    const firstBad = names.find((n) => next[n]);
    if (firstBad && formRef.current) {
      const el = formRef.current.elements.namedItem(firstBad) as HTMLElement | null;
      el?.focus();
      return false;
    }
    return true;
  }, [names, validators, readValues]);

  const reset = useCallback(() => {
    setErrors({});
    setTouched({});
  }, []);

  const fieldProps = useCallback(
    // `describedBy` is an optional id (or space-separated ids) of persistent
    // helper text for this field; it is always announced, and the error id is
    // appended on top of it once the field is invalid.
    (name: string, describedBy?: string) => {
      const show = Boolean(touched[name] && errors[name]);
      const ids: string[] = [];
      if (describedBy) ids.push(describedBy);
      if (show) ids.push(`${errorIdPrefix}${name}-error`);
      return {
        "aria-invalid": show || undefined,
        "aria-describedby": ids.length ? ids.join(" ") : undefined,
        onBlur,
        onChange,
      };
    },
    [touched, errors, onBlur, onChange, errorIdPrefix],
  );

  const errorFor = useCallback(
    (name: string) => (touched[name] ? errors[name] : undefined),
    [touched, errors],
  );

  const errorId = useCallback((name: string) => `${errorIdPrefix}${name}-error`, [errorIdPrefix]);

  return { errors, touched, validateAll, reset, fieldProps, errorFor, errorId, formRef };
}
